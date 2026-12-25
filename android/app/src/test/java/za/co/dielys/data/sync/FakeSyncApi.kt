package za.co.dielys.data.sync

import za.co.dielys.data.remote.AcceptInviteResponse
import za.co.dielys.data.remote.AccountApi
import za.co.dielys.data.remote.ApiException
import za.co.dielys.data.remote.CatchUpResponse
import za.co.dielys.data.remote.ChangeEnvelope
import za.co.dielys.data.remote.CreateInviteResponse
import za.co.dielys.data.remote.DielysJson
import za.co.dielys.data.remote.ErrorCode
import za.co.dielys.data.remote.ListChange
import za.co.dielys.data.remote.ListMember
import za.co.dielys.data.remote.ListMutation
import za.co.dielys.data.remote.MAX_SYNC_INTERVAL_MINUTES
import za.co.dielys.data.remote.MIN_SYNC_INTERVAL_MINUTES
import za.co.dielys.data.remote.Membership
import za.co.dielys.data.remote.MembershipRole
import za.co.dielys.data.remote.Mutation
import za.co.dielys.data.remote.MutationAck
import za.co.dielys.data.remote.SyncApi
import za.co.dielys.data.remote.SyncSettings
import za.co.dielys.data.remote.SyncSettingsPatch
import za.co.dielys.data.remote.Task
import za.co.dielys.data.remote.TaskChange
import za.co.dielys.data.remote.TaskList
import za.co.dielys.data.remote.TaskMutation
import za.co.dielys.domain.Timestamps
import java.io.IOException

/**
 * A `ListRoom` small enough to hold in a test: a monotonic seq per list, a
 * changelog, and an idempotency map that returns the original result on
 * redelivery.
 *
 * The point is not to reimplement the server — the server has its own 168 tests
 * against real `workerd`. It is to make the H3 offline scenarios expressible on the
 * JVM, where "the network went away mid-drain" is one boolean rather than an
 * emulator and a firewall rule (H1).
 */
class FakeSyncApi :
    SyncApi,
    AccountApi {
    /** Flip to false to make every call fail the way no network fails. */
    var online: Boolean = true

    /** Makes this many calls fail that way and then recover: a network change. */
    var dropNextCalls: Int = 0

    /** Makes every call fail the way a server that is up but broken fails. */
    var down: Boolean = false

    /** Every call that got as far as the network, refused or not. */
    var calls: Int = 0
        private set

    /**
     * Applies the next mutation and then loses the response, which is what a
     * process killed mid-drain looks like from the client side (H3.4).
     */
    var loseNextResponse: Boolean = false

    /** Makes the next mutate fail with a 4xx that no retry can fix. */
    var rejectNextWith: String? = null

    /** Makes every call fail the way an expired session fails. */
    var unauthorized: Boolean = false

    /** Lowered by tests that need to see catch-up paginate. */
    var pageSize: Int = 500

    /** Makes device registration fail the way a token the server will not take fails. */
    var rejectPushToken: Boolean = false

    /** Makes the next invite fail the way a 403 for somebody else's list fails (L3). */
    var rejectInviteWith: String? = null

    /** Makes the next accept fail the way a 403 for the wrong recipient email fails (L3). */
    var rejectAcceptWith: String? = null

    /** The invite token this fake hands out, and the only one it will accept. */
    var inviteToken: String = "invite.header.signature"

    /** Which list [acceptInvite] joins the caller to. Null means the token is dead. */
    var inviteFor: String? = null

    /** The recipient address and list title the last [createInvite] call carried. */
    var inviteEmail: String? = null
    var inviteListTitle: String? = null

    val sentBodies: MutableList<String> = mutableListOf()
    val claims: MutableList<String> = mutableListOf()

    /** Every FCM token this fake has been handed, in order, duplicates included. */
    val pushTokens: MutableList<String> = mutableListOf()

    /**
     * What `GET /auth/memberships` answers. Claiming a list adds a row, the way
     * the server does; a test can also add one directly to stand for an invite
     * the other device accepted.
     */
    val memberOf: MutableList<Membership> = mutableListOf()

    /**
     * What `GET /lists/{id}/members` answers, per list (#60). Set by a test that
     * cares; a list nobody has set up answers with nobody on it.
     */
    val membersOf: MutableMap<String, MutableList<ListMember>> = mutableMapOf()

    /**
     * Which account each device is signed in as, so a change can carry its
     * author the way the Worker stamps it (ADR 0012). A device not in here
     * writes changes with no author, like a server older than the field.
     */
    val authors: MutableMap<String, String> = mutableMapOf()

    /** Every removal this fake was asked for, as `listId to userId`. */
    val removedMembers: MutableList<Pair<String, String>> = mutableListOf()

    /** Makes the next [removeMember] fail with this code, once. */
    var rejectRemoveWith: String? = null

    /** Makes the next [listMembers] fail with this code, once. */
    var rejectMembersWith: String? = null

    /** Makes the next membership setting (order, notifications) fail with this code, once. */
    var rejectSettingWith: String? = null

    /** Every list `GET /lists/{id}/changes` was asked about, in order. */
    val changesAsked: MutableList<String> = mutableListOf()

    /**
     * What `/auth/memberships` reports as each list's head, when not simply the
     * real one. [freezeHeads] stands for the room's report to UsersRoom being
     * lost: writes keep landing, the reported head stops moving.
     */
    private var reportedHeads: Map<String, Long>? = null

    /** False stands for a server that predates `maxSeq`. */
    var reportHeads: Boolean = true

    fun freezeHeads() {
        reportedHeads = heads.toMap()
    }

    private val heads = mutableMapOf<String, Long>()
    private val changelog = mutableMapOf<String, MutableList<ChangeEnvelope>>()
    private val acks = mutableMapOf<String, MutationAck>()
    private val entities = FakeEntities()
    private var stampMillis = 1_760_000_000_000L

    override suspend fun mutate(
        listId: String,
        body: String,
    ): MutationAck {
        gate()
        sentBodies += body
        val mutation = DielysJson.wire.decodeFromString(Mutation.serializer(), body)
        if (mutation.listId != listId) {
            throw ApiException.Rejected(status = 400, code = ErrorCode.LIST_MISMATCH)
        }
        rejectNextWith?.let { code ->
            rejectNextWith = null
            throw ApiException.Rejected(status = 400, code = code)
        }

        // F5.2: the same key never produces a second changelog row, and the answer
        // is the original one, at the original seq.
        acks[mutation.idempotencyKey]?.let { original ->
            return original.copy(duplicate = true)
        }

        val ack = MutationAck(mutation.idempotencyKey, record(mutation), duplicate = false)
        acks[mutation.idempotencyKey] = ack
        if (loseNextResponse) {
            loseNextResponse = false
            throw ApiException.Transport(IOException("connection reset after apply"))
        }
        return ack
    }

    override suspend fun changes(
        listId: String,
        since: Long,
    ): CatchUpResponse {
        gate()
        changesAsked += listId
        val pending = changelog[listId].orEmpty().filter { it.seq > since }
        val page = pending.take(pageSize)
        return CatchUpResponse(
            listId = listId,
            since = since,
            changes = page,
            maxSeq = heads[listId] ?: 0L,
            truncated = page.size < pending.size,
        )
    }

    override suspend fun claimList(listId: String) {
        gate()
        claims += listId
        if (memberOf.none { it.listId == listId }) {
            memberOf += Membership(listId = listId, role = MembershipRole.OWNER)
        }
    }

    override suspend fun memberships(): List<Membership> {
        gate()
        val known = reportedHeads ?: heads
        return memberOf.map { it.copy(maxSeq = if (reportHeads) known[it.listId] else null) }
    }

    override suspend fun setListPosition(
        listId: String,
        position: String,
    ) = updateMembership(listId) { it.copy(position = position) }

    /** This account's own membership row. 403 for a list it is not on, the way
     *  the Worker answers (L3). */
    private fun updateMembership(
        listId: String,
        change: (Membership) -> Membership,
    ) {
        gate()
        rejectSettingWith?.let { code ->
            rejectSettingWith = null
            throw ApiException.Rejected(status = 404, code = code)
        }
        val index = memberOf.indexOfFirst { it.listId == listId }
        if (index < 0) throw ApiException.Rejected(status = 403, code = ErrorCode.FORBIDDEN)
        memberOf[index] = change(memberOf[index])
    }

    override suspend fun setListNotify(
        listId: String,
        events: List<String>,
    ) = updateMembership(listId) { it.copy(notify = events) }

    override suspend fun registerPushToken(fcmToken: String) {
        gate()
        if (rejectPushToken) throw ApiException.Rejected(status = 400, code = ErrorCode.MALFORMED)
        pushTokens += fcmToken
    }

    /** What `GET /auth/sync-settings` answers before any patch is applied —
     *  the same default the migration gives every real account. */
    var syncSettings: SyncSettings = SyncSettings(enabled = true, intervalMinutes = 30)

    /** When true, only `/auth/sync-settings` answers 503 — every list route is fine. */
    var syncSettingsDown = false

    override suspend fun syncSettings(): SyncSettings {
        gate()
        if (syncSettingsDown) throw ApiException.Unavailable(status = 503, code = null)
        return syncSettings
    }

    override suspend fun setSyncSettings(patch: SyncSettingsPatch): SyncSettings {
        gate()
        if (syncSettingsDown) throw ApiException.Unavailable(status = 503, code = null)
        // The server's bound (F3): out of range is `malformed`, never clamped.
        patch.intervalMinutes?.let {
            if (it !in MIN_SYNC_INTERVAL_MINUTES..MAX_SYNC_INTERVAL_MINUTES) {
                throw ApiException.Rejected(status = 400, code = ErrorCode.MALFORMED)
            }
        }
        syncSettings =
            syncSettings.copy(
                enabled = patch.enabled ?: syncSettings.enabled,
                intervalMinutes = patch.intervalMinutes ?: syncSettings.intervalMinutes,
            )
        return syncSettings
    }

    override suspend fun listMembers(listId: String): List<ListMember> {
        gate()
        rejectMembersWith?.let { code ->
            rejectMembersWith = null
            throw ApiException.Rejected(status = 403, code = code)
        }
        return membersOf[listId].orEmpty().toList()
    }

    /** How many times `DELETE /account` got through. */
    var accountDeletions: Int = 0
        private set

    override suspend fun deleteAccount() {
        gate()
        accountDeletions++
    }

    override suspend fun removeMember(
        listId: String,
        userId: String,
    ) {
        gate()
        rejectRemoveWith?.let { code ->
            rejectRemoveWith = null
            throw ApiException.Rejected(status = 403, code = code)
        }
        membersOf[listId]?.removeAll { it.userId == userId }
        removedMembers += listId to userId
    }

    override suspend fun createInvite(
        listId: String,
        email: String,
        listTitle: String,
    ): CreateInviteResponse {
        gate()
        rejectInviteWith?.let { code ->
            rejectInviteWith = null
            throw ApiException.Rejected(status = 403, code = code)
        }
        inviteFor = listId
        inviteEmail = email
        inviteListTitle = listTitle
        return CreateInviteResponse(expiresIn = INVITE_TTL_SECONDS)
    }

    override suspend fun acceptInvite(inviteToken: String): AcceptInviteResponse {
        gate()
        rejectAcceptWith?.let { code ->
            rejectAcceptWith = null
            throw ApiException.Rejected(status = 403, code = code)
        }
        val listId = inviteFor
        if (inviteToken != this.inviteToken || listId == null) {
            // The server answers 401 for an expired, mistyped or wrong-shaped
            // invite alike, so the fake does too.
            throw ApiException.Unauthorized(ErrorCode.UNAUTHORIZED)
        }

        // L3: accepting twice is a no-op, and says so rather than failing.
        val already = memberOf.any { it.listId == listId }
        if (!already) memberOf += Membership(listId = listId, role = MembershipRole.MEMBER)
        return AcceptInviteResponse(
            listId = listId,
            role = MembershipRole.MEMBER,
            alreadyMember = already,
        )
    }

    /** Answers the next invite the way the server answers a non-owner (L3). */
    fun refuseInviteAsNotOwner() {
        rejectInviteWith = ErrorCode.FORBIDDEN
    }

    /** Answers the next accept the way the server answers a mismatched recipient email (L3). */
    fun refuseAcceptAsWrongRecipient() {
        rejectAcceptWith = ErrorCode.FORBIDDEN
    }

    /** Answers the next members call the way the server answers somebody who is
     *  not on the list (#60). */
    fun refuseMembersAsNotOurs() {
        rejectMembersWith = ErrorCode.FORBIDDEN
    }

    /** Answers the next removal the way the server answers a member reaching for
     *  somebody else, or an owner trying to leave their own list (#60). */
    fun refuseRemoveAsNotAllowed() {
        rejectRemoveWith = ErrorCode.FORBIDDEN
    }

    /**
     * Puts somebody on [listId] for `GET /lists/{id}/members` to answer with.
     *
     * A function rather than letting tests build the row themselves: the screens
     * that ask this question may not name a `data.remote` type at all (E1.2),
     * and their tests are under `ui` too, so the architecture test holds them to
     * the same rule.
     */
    fun addMember(
        listId: String,
        userId: String,
        email: String,
        isOwner: Boolean = false,
    ) {
        val role = if (isOwner) MembershipRole.OWNER else MembershipRole.MEMBER
        membersOf.getOrPut(listId) { mutableListOf() } +=
            ListMember(userId = userId, email = email, role = role)
    }

    /** A change made by the other device, already on the server. */
    fun otherDevice(mutation: Mutation): ChangeEnvelope = record(mutation)

    /** The change held at [seq] of [listId], for a test to hand over as a socket would. */
    fun changeAt(
        listId: String,
        seq: Long,
    ): ChangeEnvelope? = changelog[listId].orEmpty().firstOrNull { it.seq == seq }

    /** How many changes [listId]'s changelog holds, which is how a duplicate shows. */
    fun changeCount(listId: String): Int = changelog[listId].orEmpty().size

    private fun gate() {
        calls++
        if (unauthorized) throw ApiException.Unauthorized(ErrorCode.UNAUTHORIZED)
        if (!online) throw ApiException.Transport(IOException("no network"))
        if (dropNextCalls > 0) {
            dropNextCalls--
            throw ApiException.Transport(IOException("network changed"))
        }
        if (down) throw ApiException.Unavailable(status = 503, code = null)
    }

    private fun record(mutation: Mutation): ChangeEnvelope {
        val stamp = Timestamps.iso(stampMillis++)
        val seq = (heads[mutation.listId] ?: 0L) + 1
        val change =
            when (mutation) {
                is TaskMutation -> taskChange(mutation, seq, stamp)
                is ListMutation -> listChange(mutation, seq, stamp)
            }
        heads[mutation.listId] = seq
        changelog.getOrPut(mutation.listId) { mutableListOf() } += change
        return change
    }

    private fun taskChange(
        mutation: TaskMutation,
        seq: Long,
        stamp: String,
    ) = TaskChange(
        seq = seq,
        listId = mutation.listId,
        idempotencyKey = mutation.idempotencyKey,
        deviceId = mutation.deviceId,
        serverTimestamp = stamp,
        authorUserId = authors[mutation.deviceId],
        entity = entities.task(mutation, stamp),
    )

    private fun listChange(
        mutation: ListMutation,
        seq: Long,
        stamp: String,
    ) = ListChange(
        seq = seq,
        listId = mutation.listId,
        idempotencyKey = mutation.idempotencyKey,
        deviceId = mutation.deviceId,
        serverTimestamp = stamp,
        authorUserId = authors[mutation.deviceId],
        entity = entities.list(mutation, stamp),
    )

    private companion object {
        /** Seven days, matching the server. Nothing here checks it; the server does. */
        const val INVITE_TTL_SECONDS = 604_800L
    }
}

/**
 * What the server's domain layer does with a patch: resolve it into the whole
 * entity the change carries. Creates need what only the client can know (F5.1,
 * F5.5), updates keep every field the patch leaves out (F5.4), and a tombstone
 * never lifts (F5.3).
 */
private class FakeEntities {
    private val tasks = mutableMapOf<String, Task>()
    private val lists = mutableMapOf<String, TaskList>()

    fun task(
        mutation: TaskMutation,
        stamp: String,
    ): Task {
        val patch = mutation.patch
        val current = tasks[mutation.entityId]
        val entity =
            if (current == null) {
                Task(
                    id = mutation.entityId,
                    listId = mutation.listId,
                    title = patch.title ?: incompleteCreate(),
                    done = patch.done ?: false,
                    starred = patch.starred ?: false,
                    position = patch.position ?: incompleteCreate(),
                    deletedAt = patch.deletedAt,
                    updatedAt = stamp,
                )
            } else {
                current.copy(
                    title = patch.title ?: current.title,
                    done = patch.done ?: current.done,
                    starred = patch.starred ?: current.starred,
                    position = patch.position ?: current.position,
                    deletedAt = current.deletedAt ?: patch.deletedAt,
                    updatedAt = stamp,
                )
            }
        tasks[entity.id] = entity
        return entity
    }

    fun list(
        mutation: ListMutation,
        stamp: String,
    ): TaskList {
        val patch = mutation.patch
        val current = lists[mutation.entityId]
        val entity =
            if (current == null) {
                TaskList(
                    id = mutation.entityId,
                    title = patch.title ?: incompleteCreate(),
                    backgroundPhotoUrl = patch.backgroundPhotoUrl,
                    archived = patch.archived ?: false,
                    deletedAt = patch.deletedAt,
                    updatedAt = stamp,
                )
            } else {
                current.copy(
                    title = patch.title ?: current.title,
                    backgroundPhotoUrl = patch.backgroundPhotoUrl ?: current.backgroundPhotoUrl,
                    // Not sticky, unlike the tombstone below it (ADR 0014).
                    archived = patch.archived ?: current.archived,
                    deletedAt = current.deletedAt ?: patch.deletedAt,
                    updatedAt = stamp,
                )
            }
        lists[entity.id] = entity
        return entity
    }

    private fun incompleteCreate(): Nothing =
        throw ApiException.Rejected(status = 400, code = ErrorCode.INCOMPLETE_CREATE)
}
