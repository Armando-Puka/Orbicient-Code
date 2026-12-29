import { WORKSPACE_MISSING_ERROR_CODE } from "@t3tools/contracts/orchestrationV2";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { DEFAULT_VARIANT_CHOICE_ID } from "@t3tools/shared/model";
import { fromJsonStringPretty, fromLenientJson } from "@t3tools/shared/schemaJson";
import { T3_CHAT_THEME } from "@t3tools/shared/themePalettes";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";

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

/** Parsed settings with the first fork's theme id and default variant under T3's, if it had any. */
const carryBackSettings = (settings: unknown): Option.Option<unknown> => {
  let changed = false;
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit);
    if (!isRecord(value)) return value;
    const carried = Object.fromEntries(
      Object.entries(value).map(([key, member]) => [key, visit(member)]),
    );
    if (carried.id === "variant" && carried.value === ORBICIENT_DEFAULT_VARIANT_CHOICE_ID) {
      carried.value = DEFAULT_VARIANT_CHOICE_ID;
      changed = true;
    }
    return carried;
  };
  const carried = visit(settings);
  if (isRecord(carried) && carried.defaultTheme === ORBICIENT_THEME_ID) {
    carried.defaultTheme = T3_CHAT_THEME.id;
    changed = true;
  }
  return changed ? Option.some(carried) : Option.none();
};

/** The history as `reconcileOrbicientMigrations` leaves it, for checks that only read. */
export const orbicientReconciledHistory = (
  history: ReadonlyArray<MigrationRow>,
): ReadonlyArray<MigrationRow> =>
  history.some(isOrbicientMigration)
    ? history.filter((row) => !isOrbicientMigration(row))
    : history;

const decodeSettingsJsonExit = Schema.decodeUnknownExit(fromLenientJson(Schema.Unknown));
const encodeSettingsJson = Schema.encodeUnknownEffect(fromJsonStringPretty(Schema.Unknown));

// Outside the database transaction, so it runs before the migration row is deleted: a crash in
// between runs it again. Without the server's config (tests of the database alone) it is skipped.
const rewriteSettingsFile = Effect.fn("rewriteOrbicientSettingsFile")(function* () {
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const fs = yield* Effect.serviceOption(FileSystem.FileSystem);
  const path = yield* Effect.serviceOption(Path.Path);
  if (Option.isNone(config) || Option.isNone(fs) || Option.isNone(path)) return;
  const { settingsPath } = config.value;
  const raw = yield* fs.value.readFileString(settingsPath).pipe(Effect.option);
  if (Option.isNone(raw)) return;
  const parsed = decodeSettingsJsonExit(raw.value);
  // An unreadable file is left for the settings service to report.
  if (Exit.isFailure(parsed)) return;
  const carried = carryBackSettings(parsed.value);
  if (Option.isNone(carried)) return;
  yield* encodeSettingsJson(carried.value).pipe(
    Effect.flatMap((contents) =>
      writeFileStringAtomically({ filePath: settingsPath, contents: `${contents}\n` }),
    ),
    Effect.provideService(FileSystem.FileSystem, fs.value),
    Effect.provideService(Path.Path, path.value),
    Effect.catch((error) =>
      Effect.logWarning("The first fork's settings could not be carried back").pipe(
        Effect.annotateLogs({ settingsPath, error: String(error) }),
      ),
    ),
  );
});

// Only JSON columns hold these values; raw text (prompts, plans, messages) is never rewritten.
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
      AND substr(c.name, -5) = '_json'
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
 * Once, for a database with the first fork's 128: re-applies its session-label rename, returns
 * the values the first fork renamed (variant, error code, theme id) to T3's names in the database
 * and the settings file, then drops that 128 so T3's 128 onward run.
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
  yield* rewriteSettingsFile();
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
