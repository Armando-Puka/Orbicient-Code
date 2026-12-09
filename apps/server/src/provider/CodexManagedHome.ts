import type { CodexSettings, ProviderInstanceId } from "@orbicient/contracts";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { resolveCodexHomeLayout } from "./Drivers/CodexHomeLayout.ts";

export const resolveManagedCodexHomeLayout = Effect.fn("resolveManagedCodexHomeLayout")(function* (
  stateDir: string,
  instanceId: ProviderInstanceId,
  config: CodexSettings,
) {
  const path = yield* Path.Path;
  // Another instance gets a private home of its own; Codex's default home is never shared or linked.
  return yield* resolveCodexHomeLayout({
    homePath:
      config.homePath.trim() ||
      (instanceId === "codex" ? "" : path.join(stateDir, "providers", "codex", instanceId, "home")),
  });
});
