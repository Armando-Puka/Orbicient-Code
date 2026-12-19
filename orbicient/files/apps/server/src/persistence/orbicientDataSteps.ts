import { WORKSPACE_MISSING_ERROR_CODE } from "@t3tools/contracts";
import { DEFAULT_VARIANT_CHOICE_ID } from "@t3tools/shared/model";
import { T3_CHAT_THEME } from "@t3tools/shared/themePalettes";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

type MigrationRow = { readonly id: number; readonly name: string };

// The first fork recorded its own migration under T3's number 128; T3's 128 onward never ran there.
const ORBICIENT_MIGRATION_ID = 128;
const ORBICIENT_MIGRATION_NAME = "AuthSessionClientLabels";

const isOrbicientMigration = (row: MigrationRow) =>
  row.id === ORBICIENT_MIGRATION_ID && row.name === ORBICIENT_MIGRATION_NAME;

// Stored values the first fork wrote under its own names, and the names this build reads.
const ORBICIENT_THEME_ID = "orbicient";
const ORBICIENT_DEFAULT_VARIANT_CHOICE_ID = "orbicient:default";
const ORBICIENT_WORKSPACE_MISSING_ERROR_CODE = "orbicient_workspace_missing";

// Matched as whole JSON members: inside a JSON string every quote is escaped, so text that merely
// quotes one of these values never matches.
const RENAMED_JSON_MEMBERS: ReadonlyArray<readonly [from: string, to: string]> = [
  ["value", ORBICIENT_DEFAULT_VARIANT_CHOICE_ID, DEFAULT_VARIANT_CHOICE_ID],
  ["code", ORBICIENT_WORKSPACE_MISSING_ERROR_CODE, WORKSPACE_MISSING_ERROR_CODE],
  ["lastErrorCode", ORBICIENT_WORKSPACE_MISSING_ERROR_CODE, WORKSPACE_MISSING_ERROR_CODE],
].map(([member, from, to]) => [
  `${JSON.stringify(member)}:${JSON.stringify(from)}`,
  `${JSON.stringify(member)}:${JSON.stringify(to)}`,
]);
const RENAMED_JSON_MEMBER_MARK = '":"orbicient';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const carryBackValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(carryBackValue);
  if (!isRecord(value)) return value;
  const carried = Object.fromEntries(
    Object.entries(value).map(([key, member]) => [key, carryBackValue(member)]),
  );
  if (carried.id === "variant" && carried.value === ORBICIENT_DEFAULT_VARIANT_CHOICE_ID) {
    carried.value = DEFAULT_VARIANT_CHOICE_ID;
  }
  return carried;
};

/** A parsed settings file with the first fork's theme id and default variant under T3's names. */
export const carryBackOrbicientSettings = (settings: unknown): unknown => {
  const carried = carryBackValue(settings);
  if (isRecord(carried) && carried.defaultTheme === ORBICIENT_THEME_ID) {
    carried.defaultTheme = T3_CHAT_THEME.id;
  }
  return carried;
};

/** The history as `reconcileOrbicientMigrations` leaves it, for checks that only read. */
export const orbicientReconciledHistory = (
  history: ReadonlyArray<MigrationRow>,
): ReadonlyArray<MigrationRow> =>
  history.some(isOrbicientMigration)
    ? history.filter((row) => !isOrbicientMigration(row))
    : history;

// Every text column of every ordinary table, so each stored copy (events and projections) agrees.
const rewriteRenamedJsonMembers = Effect.fn("rewriteRenamedJsonMembers")(function* (
  sql: SqlClient.SqlClient,
) {
  const columns = yield* sql<{ readonly tableName: string; readonly columnName: string }>`
    SELECT m.name AS tableName, c.name AS columnName
    FROM sqlite_master AS m, pragma_table_info(m.name) AS c
    WHERE m.type = 'table'
      AND m.name NOT LIKE 'sqlite_%'
      AND m.sql NOT LIKE 'CREATE VIRTUAL TABLE%'
      AND upper(c.type) = 'TEXT'
  `;
  for (const { tableName, columnName } of columns) {
    const column = sql(columnName);
    const rewritten = RENAMED_JSON_MEMBERS.reduce(
      (expression, [from, to]) => sql`replace(${expression}, ${from}, ${to})`,
      sql`${column}`,
    );
    yield* sql`
      UPDATE ${sql(tableName)} SET ${column} = ${rewritten}
      WHERE instr(${column}, ${RENAMED_JSON_MEMBER_MARK}) > 0
    `;
  }
});

/**
 * Drops the first fork's record of its migration 128 so T3's 128 onward run, and applies that
 * migration's effect once more in the same transaction: session labels the clients wrote under
 * T3's name show under Orbicient's, as the branded clients now write them. Stored values the
 * first fork renamed (the default variant, the workspace-missing error) return to T3's names.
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
      yield* rewriteRenamedJsonMembers(sql);
      yield* sql`
        DELETE FROM effect_sql_migrations
        WHERE migration_id = ${ORBICIENT_MIGRATION_ID} AND name = ${ORBICIENT_MIGRATION_NAME}
      `;
    }),
  );
});
