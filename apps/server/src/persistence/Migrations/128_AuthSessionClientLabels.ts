import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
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
