/**
 * Migration runner for DO SQLite (G1). No business rules here (D1) — it
 * decides nothing except which files have not run yet.
 *
 * The SQL itself stays in `migrations/*.sql` and arrives here as text modules
 * (see the `Text` rule in wrangler.jsonc), so the files on disk remain the
 * single source of truth and are not duplicated as string literals.
 *
 * Each DO class has its own directory and its own `_migrations` table. They
 * are separate schemas that happen to share a runner; a version number means
 * nothing across the two.
 */
import listV1 from "../../migrations/list/0001_initial.sql";
import listV2 from "../../migrations/list/0002_list_state.sql";
import listV3 from "../../migrations/list/0003_change_author.sql";
import listV4 from "../../migrations/list/0004_list_archived.sql";
import usersV1 from "../../migrations/users/0001_initial.sql";
import usersV2 from "../../migrations/users/0002_devices.sql";
import usersV3 from "../../migrations/users/0003_rate_limits.sql";
import usersV4 from "../../migrations/users/0004_membership_position.sql";
import usersV5 from "../../migrations/users/0005_magic_links.sql";
import usersV6 from "../../migrations/users/0006_magic_link_delivery.sql";
import usersV7 from "../../migrations/users/0007_list_heads.sql";
import usersV8 from "../../migrations/users/0008_account_deletion_requests.sql";
import usersV9 from "../../migrations/users/0009_magic_link_codes.sql";
import usersV10 from "../../migrations/users/0010_ws_tickets.sql";
import usersV11 from "../../migrations/users/0011_sync_settings.sql";
import usersV12 from "../../migrations/users/0012_membership_notify.sql";
import usersV13 from "../../migrations/users/0013_refresh_token_replaced_by.sql";
import usersV14 from "../../migrations/users/0014_voice_corrections.sql";
import usersV15 from "../../migrations/users/0015_shared_voice_corrections.sql";
import usersV16 from "../../migrations/users/0016_password_set_at.sql";
import usersV17 from "../../migrations/users/0017_apns_devices.sql";

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** Ordered, forward-only. Never edit an entry once merged — add a new one. */
export const LIST_MIGRATIONS: readonly Migration[] = [
  { version: 1, name: "0001_initial", sql: listV1 },
  { version: 2, name: "0002_list_state", sql: listV2 },
  { version: 3, name: "0003_change_author", sql: listV3 },
  { version: 4, name: "0004_list_archived", sql: listV4 },
];

export const USERS_MIGRATIONS: readonly Migration[] = [
  { version: 1, name: "0001_initial", sql: usersV1 },
  { version: 2, name: "0002_devices", sql: usersV2 },
  { version: 3, name: "0003_rate_limits", sql: usersV3 },
  { version: 4, name: "0004_membership_position", sql: usersV4 },
  { version: 5, name: "0005_magic_links", sql: usersV5 },
  { version: 6, name: "0006_magic_link_delivery", sql: usersV6 },
  { version: 7, name: "0007_list_heads", sql: usersV7 },
  { version: 8, name: "0008_account_deletion_requests", sql: usersV8 },
  { version: 9, name: "0009_magic_link_codes", sql: usersV9 },
  { version: 10, name: "0010_ws_tickets", sql: usersV10 },
  { version: 11, name: "0011_sync_settings", sql: usersV11 },
  { version: 12, name: "0012_membership_notify", sql: usersV12 },
  { version: 13, name: "0013_refresh_token_replaced_by", sql: usersV13 },
  { version: 14, name: "0014_voice_corrections", sql: usersV14 },
  { version: 15, name: "0015_shared_voice_corrections", sql: usersV15 },
  { version: 16, name: "0016_password_set_at", sql: usersV16 },
  { version: 17, name: "0017_apns_devices", sql: usersV17 },
];

/**
 * Applies every migration newer than the recorded version and returns the
 * version now in effect.
 *
 * The caller runs this inside `blockConcurrencyWhile` (D3) so no request can
 * observe a half-migrated schema, and inside one transaction so a migration
 * that throws halfway leaves the DO on the old version rather than on a
 * shape no file describes.
 */
export function applyPendingMigrations(sql: SqlStorage, migrations: readonly Migration[]): number {
  // Bootstrap: on a fresh DO this table does not exist yet, and 0001 cannot
  // create it before we are able to ask which version is applied.
  sql.exec("CREATE TABLE IF NOT EXISTS _migrations (version INTEGER PRIMARY KEY)");

  const current = currentVersion(sql);

  for (const migration of migrations) {
    if (migration.version <= current) continue;
    sql.exec(migration.sql);
  }

  return currentVersion(sql);
}

export function currentVersion(sql: SqlStorage): number {
  const row = sql.exec("SELECT MAX(version) AS version FROM _migrations").one();
  return typeof row.version === "number" ? row.version : 0;
}
