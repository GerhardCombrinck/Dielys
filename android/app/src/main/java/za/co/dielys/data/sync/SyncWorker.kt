package za.co.dielys.data.sync

import android.content.Context
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.hilt.work.HiltWorker
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import dagger.assisted.Assisted
import dagger.assisted.AssistedInject
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import za.co.dielys.R
import za.co.dielys.data.local.SyncPrefs
import za.co.dielys.data.local.withChosenLocale
import za.co.dielys.data.notify.ListNotifier
import za.co.dielys.di.ApplicationScope
import java.util.concurrent.TimeUnit
import javax.inject.Inject
import javax.inject.Singleton

/**
 * The drain, as `WorkManager` work rather than a coroutine tied to a `ViewModel`
 * scope. The distinction is the whole of H3.4: a scope dies with the process, and
 * the outbox has to be drained by something that comes back after the process is
 * killed.
 *
 * The worker itself holds no logic — it is a lifecycle wrapper around [SyncEngine]
 * so the engine stays testable on the JVM.
 */
@HiltWorker
class SyncWorker
    @AssistedInject
    constructor(
        @Assisted context: Context,
        @Assisted params: WorkerParameters,
        private val engine: SyncEngine,
        private val notifier: ListNotifier,
    ) : CoroutineWorker(context, params) {
        override suspend fun doWork(): Result {
            // Two quick further attempts before this is `WorkManager`'s to retry:
            // its shortest backoff is far longer than a network change takes.
            val outcome = engine.syncWithQuickRetry()
            // Whatever this run applied is in Room by now, however it ended — a
            // run that failed on its last list still brought the others in, and
            // their news should not wait for `WorkManager`'s retry (ADR 0012). Not
            // once the session is gone, though: that is a phone about to be signed
            // out.
            if (outcome !is SyncOutcome.SessionExpired) notifier.postPending()
            return when (outcome) {
                is SyncOutcome.Success -> Result.success()
                // Retried forever with backoff. There is no "give up" for a pending
                // mutation: the user made that edit and it has to land eventually.
                // Coming back to the app does not wait this out
                // ([SyncScheduler.requestSyncNow]).
                is SyncOutcome.Retry -> Result.retry()
                // Nothing to back off into — a login re-enqueues this work. Retrying
                // here would be a slow hot loop against the auth endpoint.
                is SyncOutcome.SessionExpired -> Result.failure()
            }
        }

        /**
         * Expedited work (a wake push, [SyncScheduler.requestUrgentSync]) runs as a
         * foreground service before Android 12, and a foreground service has to
         * show something while it runs. A quiet one, on its own low channel.
         */
        override suspend fun getForegroundInfo(): ForegroundInfo {
            val strings = applicationContext.withChosenLocale()
            val manager = NotificationManagerCompat.from(applicationContext)
            manager.createNotificationChannel(
                NotificationChannelCompat
                    .Builder(SYNC_CHANNEL_ID, NotificationManagerCompat.IMPORTANCE_MIN)
                    .setName(strings.getString(R.string.sync_channel_name))
                    .build(),
            )
            val notification =
                NotificationCompat
                    .Builder(applicationContext, SYNC_CHANNEL_ID)
                    .setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle(strings.getString(R.string.sync_notification))
                    .setSilent(true)
                    .build()
            return ForegroundInfo(SYNC_NOTIFICATION_ID, notification)
        }

        private companion object {
            const val SYNC_CHANNEL_ID = "sync"
            const val SYNC_NOTIFICATION_ID = 2
        }
    }

/**
 * The one place work is enqueued, so "sync now" means the same thing whether it
 * came from a user action, a push, or app start-up.
 *
 * An interface because [za.co.dielys.data.DielysRepository] calls it after every
 * write, and the H3 tests exercise that path on the JVM. `WorkManager` needs a
 * `Context` and a background thread; the invariant being tested does not.
 */
interface SyncScheduler {
    /** Called after every local write. Asks for a drain; never waits for one. */
    fun requestSync()

    /**
     * A wake push arrived (M2). The same drain, asked to run now rather than when
     * a dozing phone next gets round to it — a notification that turns up an
     * hour late is not much of one (ADR 0012).
     */
    fun requestUrgentSync() = requestSync()

    /**
     * Somebody has just come back to the app. The same drain again, but in place
     * of whatever is queued rather than behind it: a run sitting out its backoff
     * would otherwise hold this one until the backoff ended, with the screen it
     * is meant to update already being looked at.
     */
    fun requestSyncNow() = requestSync()

    /** A floor under the push path (H3.12). */
    fun schedulePeriodicSync()
}

@Singleton
class WorkManagerSyncScheduler
    @Inject
    constructor(
        private val workManager: WorkManager,
        private val syncPrefs: SyncPrefs,
        @ApplicationScope scope: CoroutineScope,
    ) : SyncScheduler {
        init {
            // Settings writes only the preference (E1.2: no view model reaches
            // into WorkManager directly) — this is what makes a changed toggle
            // or interval take effect immediately instead of waiting for the
            // next process start-up to read it.
            //
            // Also asks for an immediate drain, not just a rescheduled floor:
            // SyncEngine.syncSyncSettings (ADR 0010) is what actually pushes
            // the new value to the server, and that should not wait for the
            // next periodic tick (which could be half an hour away, or never,
            // if this same change just turned syncing off).
            scope.launch {
                combine(syncPrefs.syncEnabled, syncPrefs.syncIntervalMinutes) { enabled, minutes ->
                    enabled to minutes
                }.collect {
                    schedulePeriodicSync()
                    requestSync()
                }
            }
        }

        /**
         * `APPEND_OR_REPLACE` keeps a single chain: a burst of ticks while offline
         * enqueues one drain, not twenty.
         */
        override fun requestSync() = enqueueDrain(expedited = false)

        /**
         * Expedited, falling back to ordinary work once the app's expedited quota
         * is spent — never refused. The high-priority push that asks for this is
         * what lets a dozing phone run it straight away.
         */
        override fun requestUrgentSync() = enqueueDrain(expedited = true)

        /**
         * `REPLACE`, the one place it is used. It cancels a run that is waiting
         * for its backoff, which is the point, and one that is in flight, which
         * is merely a waste: the outbox is in Room and every step is idempotent,
         * so the run that replaces it does the same work (H3.4).
         *
         * Not expedited. The app is in front of somebody, so ordinary work
         * starts at once, and the expedited quota is for the push that has to
         * get a dozing phone moving.
         */
        override fun requestSyncNow() =
            enqueueDrain(expedited = false, policy = ExistingWorkPolicy.REPLACE)

        private fun enqueueDrain(
            expedited: Boolean,
            policy: ExistingWorkPolicy = ExistingWorkPolicy.APPEND_OR_REPLACE,
        ) {
            val request =
                OneTimeWorkRequestBuilder<SyncWorker>()
                    .setConstraints(NETWORK)
                    .setBackoffCriteria(
                        BackoffPolicy.EXPONENTIAL,
                        BACKOFF_SECONDS,
                        TimeUnit.SECONDS,
                    )
            if (expedited) request.setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            workManager.enqueueUniqueWork(DRAIN_WORK, policy, request.build())
        }

        /**
         * FCM is best-effort — a dropped data message must not mean a list that
         * never catches up (H3.12), unless the settings screen has turned this
         * floor off. Reads [SyncPrefs] fresh on every call rather than being
         * told the values, so both the [init] collector and the app-start-up
         * caller in `DielysApplication` go through the one place this happens.
         *
         * `UPDATE` (not `KEEP`) so a changed interval actually takes effect on an
         * already-enqueued job instead of being silently ignored.
         */
        override fun schedulePeriodicSync() {
            if (!syncPrefs.syncEnabled.value) {
                workManager.cancelUniqueWork(PERIODIC_WORK)
                return
            }
            workManager.enqueueUniquePeriodicWork(
                PERIODIC_WORK,
                ExistingPeriodicWorkPolicy.UPDATE,
                PeriodicWorkRequestBuilder<SyncWorker>(
                    syncPrefs.syncIntervalMinutes.value,
                    TimeUnit.MINUTES,
                ).setConstraints(NETWORK)
                    .setBackoffCriteria(
                        BackoffPolicy.EXPONENTIAL,
                        BACKOFF_SECONDS,
                        TimeUnit.SECONDS,
                    ).build(),
            )
        }

        private companion object {
            const val DRAIN_WORK = "dielys-sync-drain"
            const val PERIODIC_WORK = "dielys-sync-periodic"
            const val BACKOFF_SECONDS = 30L
            val NETWORK: Constraints =
                Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        }
    }
