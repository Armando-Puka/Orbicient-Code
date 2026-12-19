import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

type MigrationRow = { readonly id: number; readonly name: string };

// The first fork recorded its own migration under T3's number 128; T3's 128 onward never ran there.
const ORBICIENT_MIGRATION_ID = 128;
const ORBICIENT_MIGRATION_NAME = "AuthSessionClientLabels";

const isOrbicientMigration = (row: MigrationRow) =>
  row.id === ORBICIENT_MIGRATION_ID && row.name === ORBICIENT_MIGRATION_NAME;

/** The history as `reconcileOrbicientMigrations` leaves it, for checks that only read. */
export const orbicientReconciledHistory = (
  history: ReadonlyArray<MigrationRow>,
): ReadonlyArray<MigrationRow> =>
  history.some(isOrbicientMigration)
    ? history.filter((row) => !isOrbicientMigration(row))
    : history;

/**
 * Drops the first fork's record of its migration 128 so T3's 128 onward run, and applies that
 * migration's effect once more in the same transaction: session labels the clients wrote under
 * T3's name show under Orbicient's, as the branded clients now write them.
 */
export const reconcileOrbicientMigrations = Effect.fn("reconcileOrbicientMigrations")(function* (
  sql: SqlClient.SqlClient,
) {
  const ledger = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (ledger.length === 0) return;
  const recorded = yield* sql`
    SELECT 1 FROM effect_sql_migrations
    WHERE migration_id = ${ORBICIENT_MIGRATION_ID} AND name = ${ORBICIENT_MIGRATION_NAME}
  `;
  // Only the owner's database takes the write lock; every other start stays a read.
  if (recorded.length === 0) return;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`
        UPDATE auth_sessions
        SET client_label = CASE client_label
          WHEN 'T3 Code Web' THEN 'Orbicient Code Web'
          WHEN 'T3 Code Desktop' THEN 'Orbicient Code Desktop'
          WHEN 'T3 Code Mobile' THEN 'Orbicient Code Mobile'
        END
        WHERE client_label IN ('T3 Code Web', 'T3 Code Desktop', 'T3 Code Mobile')
      `;
      yield* sql`
        DELETE FROM effect_sql_migrations
        WHERE migration_id = ${ORBICIENT_MIGRATION_ID} AND name = ${ORBICIENT_MIGRATION_NAME}
      `;
    }),
  );
});
