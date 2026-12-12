import { assert, it } from "@effect/vitest";
import { ACP_SESSION_MODE_OPTION_ID } from "@orbicient/provider-acp/server/sessionConfig";
import * as Effect from "effect/Effect";

import { refuseAgentModePick } from "./delegatedTaskModes.ts";

it.effect("refuses an agent's own mode from a caller below full access", () =>
  Effect.gen(function* () {
    const failure = yield* refuseAgentModePick({
      callerRuntimeMode: "approval-required",
      picked: [{ id: ACP_SESSION_MODE_OPTION_ID, value: "yolo" }],
      descriptors: [],
      held: undefined,
    }).pipe(Effect.flip);
    assert.equal(failure.code, "runtime_mode_escalation_denied");
    assert.include(failure.message, "which Orbicient cannot hold to approval-required.");
  }),
);
