import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@orbicient/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

layer("128_AuthSessionClientLabels", (it) => {
  it.effect(
    "rewrites stored client labels 'T3 Code Web' and 'T3 Code Desktop' to Orbicient Code, and leaves other labels",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 127 });

        const labels: Record<string, string | null> = {
          web: "T3 Code Web",
          desktop: "T3 Code Desktop",
          mobile: "T3 Code Mobile",
          named: "Ari's laptop",
          prefixed: "T3 Code Web (old)",
          unlabeled: null,
        };
        for (const [sessionId, label] of Object.entries(labels)) {
          yield* sql`
            INSERT INTO auth_sessions (
              session_id, subject, scopes, method, client_label, issued_at, expires_at
            ) VALUES (
              ${sessionId}, 'owner', '[]', 'browser-session-cookie', ${label},
              '2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'
            )
          `;
        }

        yield* runMigrations({ toMigrationInclusive: 128 });

        const rows = yield* sql<{ session_id: string; client_label: string | null }>`
          SELECT session_id, client_label FROM auth_sessions ORDER BY session_id
        `;
        assert.deepStrictEqual(
          Object.fromEntries(rows.map((row) => [row.session_id, row.client_label])),
          {
            desktop: "Orbicient Code Desktop",
            mobile: "Orbicient Code Mobile",
            named: "Ari's laptop",
            prefixed: "T3 Code Web (old)",
            unlabeled: null,
            web: "Orbicient Code Web",
          },
        );
      }),
  );
});
