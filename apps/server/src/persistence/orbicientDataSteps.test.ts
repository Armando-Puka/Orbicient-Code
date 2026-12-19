import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { readServerSettingsFromDisk } from "../serverSettings.ts";
import { checkMigrationHistory, migrationManifest, runMigrations } from "./Migrations.ts";
import { orbicientReconciledHistory, reconcileOrbicientMigrations } from "./orbicientDataSteps.ts";
import * as SqlitePersistence from "./Sqlite.ts";

// The first fork's migration 128, as it shipped; its number is T3's RunRestartContinuationIndex.
const FirstForkAuthSessionClientLabels = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE auth_sessions
    SET client_label = CASE client_label
      WHEN 'T3 Code Web' THEN 'Orbicient Code Web'
      WHEN 'T3 Code Desktop' THEN 'Orbicient Code Desktop'
      WHEN 'T3 Code Mobile' THEN 'Orbicient Code Mobile'
    END
    WHERE client_label IN ('T3 Code Web', 'T3 Code Desktop', 'T3 Code Mobile')
  `;
});

const insertSession = (sessionId: string, label: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO auth_sessions (session_id, subject, scopes, method, issued_at, expires_at, client_label)
      VALUES (${sessionId}, 'owner', '[]', 'browser-session-cookie', '2026-12-01', '2027-12-01', ${label})
    `;
  });

const labels = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly session_id: string; readonly client_label: string }>`
    SELECT session_id, client_label FROM auth_sessions ORDER BY session_id
  `;
  return rows.map((row) => [row.session_id, row.client_label] as const);
});

// Shaped like the owner's database: T3's migrations 1–127, then the first fork's 128.
const seedOwnerDatabase = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations({ toMigrationInclusive: 127 });
  yield* insertSession("session-web", "T3 Code Web");
  yield* insertSession("session-desktop", "Orbicient Code Desktop");
  yield* Migrator.make({})({
    loader: Migrator.fromRecord({
      "128_AuthSessionClientLabels": FirstForkAuthSessionClientLabels,
    }),
  });
  for (const threadId of ["thread-a", "thread-b"]) {
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads
        (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
         created_at, updated_at, payload_json)
      VALUES (${threadId}, 'project', ${threadId}, 'codex', 'full-access', 'default',
              '2026-12-01', '2026-12-01', '{}')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_events (event_id, thread_id, event_type, occurred_at, payload_json)
      VALUES (${`event-${threadId}`}, ${threadId}, 'thread.created', '2026-12-01', '{}')
    `;
  }
  // A label written after the first fork's 128 ran, which its effect would still rename.
  yield* insertSession("session-late", "T3 Code Mobile");
});

const OPENCODE_THREAD_PAYLOAD = JSON.stringify({
  modelSelection: {
    instanceId: "opencode",
    model: "anthropic/claude-sonnet",
    options: [{ id: "variant", value: "orbicient:default" }],
  },
});
const MISSING_WORKSPACE_PAYLOAD = JSON.stringify({
  lastErrorCode: "orbicient_workspace_missing",
  lastError: { code: "orbicient_workspace_missing", message: "The folder is gone." },
});
// A message that quotes the old values as text; only stored values are rewritten.
const QUOTING_MESSAGE_PAYLOAD = JSON.stringify({
  text: 'Set {"value":"orbicient:default"} and {"code":"orbicient_workspace_missing"} back.',
});

const insertThreadPayload = (threadId: string, payload: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads
        (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
         created_at, updated_at, payload_json)
      VALUES (${threadId}, 'project', ${threadId}, 'opencode', 'full-access', 'default',
              '2026-12-01', '2026-12-01', ${payload})
    `;
    yield* sql`
      INSERT INTO orchestration_v2_events (event_id, thread_id, event_type, occurred_at, payload_json)
      VALUES (${`event-${threadId}`}, ${threadId}, 'thread.meta-updated', '2026-12-01', ${payload})
    `;
  });

const storedPayloads = (threadId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const thread = yield* sql<{ readonly payload_json: string }>`
      SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
    `;
    const event = yield* sql<{ readonly payload_json: string }>`
      SELECT payload_json FROM orchestration_v2_events WHERE event_id = ${`event-${threadId}`}
    `;
    return [thread[0]?.payload_json, event[0]?.payload_json];
  });

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

describe("Orbicient data steps", () => {
  it.effect("a database with Orbicient's 128 runs T3's 128 to 161 and keeps every thread", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedOwnerDatabase;
      const executed = yield* runMigrations();
      assert.deepStrictEqual(
        executed.map(([id]) => id),
        migrationManifest.filter(([id]) => id >= 128).map(([id]) => id),
      );
      assert.deepStrictEqual(yield* history, migrationManifest);
      const threads = yield* sql<{ readonly thread_id: string }>`
        SELECT thread_id FROM orchestration_v2_projection_threads ORDER BY thread_id
      `;
      assert.deepStrictEqual(
        threads.map((row) => row.thread_id),
        ["thread-a", "thread-b"],
      );
      const events = yield* sql<{ readonly thread_id: string }>`
        SELECT thread_id FROM orchestration_v2_events ORDER BY thread_id
      `;
      assert.deepStrictEqual(
        events.map((row) => row.thread_id),
        ["thread-a", "thread-b"],
      );
      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("the AuthSessionClientLabels effect is applied once", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedOwnerDatabase;
      yield* runMigrations();
      assert.deepStrictEqual(yield* labels, [
        ["session-desktop", "Orbicient Code Desktop"],
        ["session-late", "Orbicient Code Mobile"],
        ["session-web", "Orbicient Code Web"],
      ]);
      yield* insertSession("session-after", "T3 Code Web");
      yield* reconcileOrbicientMigrations(sql);
      yield* runMigrations();
      assert.deepStrictEqual((yield* labels)[0], ["session-after", "T3 Code Web"]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("an OpenCode thread's default variant is read under T3's id", () =>
    Effect.gen(function* () {
      yield* seedOwnerDatabase;
      yield* insertThreadPayload("thread-opencode", OPENCODE_THREAD_PAYLOAD);
      yield* insertThreadPayload("thread-quoting", QUOTING_MESSAGE_PAYLOAD);
      yield* runMigrations();
      const expected = OPENCODE_THREAD_PAYLOAD.replace('"orbicient:default"', '"t3:default"');
      assert.deepStrictEqual(yield* storedPayloads("thread-opencode"), [expected, expected]);
      assert.deepStrictEqual(yield* storedPayloads("thread-quoting"), [
        QUOTING_MESSAGE_PAYLOAD,
        QUOTING_MESSAGE_PAYLOAD,
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("a stored workspace-missing error is read under T3's code", () =>
    Effect.gen(function* () {
      yield* seedOwnerDatabase;
      yield* insertThreadPayload("thread-missing", MISSING_WORKSPACE_PAYLOAD);
      yield* runMigrations();
      const expected = MISSING_WORKSPACE_PAYLOAD.replaceAll(
        '"orbicient_workspace_missing"',
        '"t3_workspace_missing"',
      );
      assert.deepStrictEqual(yield* storedPayloads("thread-missing"), [expected, expected]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("a raw-text column containing the literal member is left unchanged", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedOwnerDatabase;
      const raw = '{"value":"orbicient:default","code":"orbicient_workspace_missing"}';
      yield* sql`CREATE TABLE prompts (prompt TEXT, payload_json TEXT)`;
      yield* sql`INSERT INTO prompts (prompt, payload_json) VALUES (${raw}, ${raw})`;
      yield* runMigrations();
      const rows = yield* sql<{ readonly prompt: string; readonly payload_json: string }>`
        SELECT prompt, payload_json FROM prompts
      `;
      assert.deepStrictEqual(
        rows.map((row) => [row.prompt, row.payload_json]),
        [[raw, '{"value":"t3:default","code":"t3_workspace_missing"}']],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("leaves a T3 database alone", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* insertSession("session-web", "T3 Code Web");
      yield* reconcileOrbicientMigrations(sql);
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.deepStrictEqual(yield* labels, [["session-web", "T3 Code Web"]]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it("the read-only history check accepts the owner's history and still rejects others", () => {
    const owner = [
      ...migrationManifest.filter(([id]) => id <= 127).map(([id, name]) => ({ id, name })),
      { id: 128, name: "AuthSessionClientLabels" },
    ];
    assert.deepStrictEqual(orbicientReconciledHistory(owner), owner.slice(0, 127));
    const checked = checkMigrationHistory(owner);
    assert.strictEqual(checked.reason, undefined);
    assert.strictEqual(checked.latest, 127);
    const foreign = [...owner.slice(0, 127), { id: 128, name: "SomethingElse" }];
    assert.notStrictEqual(checkMigrationHistory(foreign).reason, undefined);
  });
});

// A settings file the first fork saved, with its names for T3's theme and default variant.
const FIRST_FORK_SETTINGS = `{
  "defaultTheme": "orbicient",
  "defaultModelSelection": {
    "instanceId": "opencode",
    "model": "anthropic/claude-sonnet",
    "options": [{ "id": "variant", "value": "orbicient:default" }]
  }
}`;

const settingsLayer = Layer.mergeAll(
  ManagedPolicy.layerTest(),
  ServerConfig.layerTest(process.cwd(), { prefix: "orbicient-data-steps-settings-test-" }),
).pipe(Layer.provideMerge(NodeServices.layer));

const writeSettings = (contents: string) =>
  Effect.gen(function* () {
    const { settingsPath } = yield* ServerConfig.ServerConfig;
    yield* (yield* FileSystem.FileSystem).writeFileString(settingsPath, contents);
  });

const settingsOnDisk = Effect.gen(function* () {
  const { settingsPath } = yield* ServerConfig.ServerConfig;
  return yield* (yield* FileSystem.FileSystem).readFileString(settingsPath);
});

it.layer(settingsLayer)("Orbicient settings carry-back", (it) => {
  it.effect("the settings file is carried back once, when the first fork's 128 is present", () =>
    Effect.gen(function* () {
      yield* writeSettings(FIRST_FORK_SETTINGS);
      yield* runMigrations();
      assert.strictEqual(yield* settingsOnDisk, FIRST_FORK_SETTINGS);
      yield* Effect.gen(function* () {
        yield* seedOwnerDatabase;
        yield* writeSettings(FIRST_FORK_SETTINGS);
        yield* runMigrations();
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })));
      const carried = JSON.parse(yield* settingsOnDisk);
      assert.strictEqual(carried.defaultTheme, "t3-chat");
      assert.deepStrictEqual(carried.defaultModelSelection.options, [
        { id: "variant", value: "t3:default" },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("the server's database layer carries the settings file back", () =>
    Effect.gen(function* () {
      const { dbPath } = yield* ServerConfig.ServerConfig;
      yield* seedOwnerDatabase.pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
      yield* writeSettings(FIRST_FORK_SETTINGS);
      yield* Layer.build(SqlitePersistence.layerConfig).pipe(Effect.scoped);
      assert.strictEqual(JSON.parse(yield* settingsOnDisk).defaultTheme, "t3-chat");
    }),
  );

  it.effect("a custom theme with id orbicient set after the carry-back stays orbicient", () =>
    Effect.gen(function* () {
      yield* seedOwnerDatabase;
      yield* writeSettings(FIRST_FORK_SETTINGS);
      yield* runMigrations();
      yield* writeSettings(`{ "defaultTheme": "orbicient" }`);
      yield* runMigrations();
      const settings = yield* readServerSettingsFromDisk;
      assert.strictEqual(settings.defaultTheme, "orbicient");
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
