import { ProviderDriverKind, type CodexSettings } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";

export interface CodexHomeLayout {
  /** The CODEX_HOME this instance runs with. */
  readonly homePath: string;
  /** Set only when the instance names its own home; otherwise Codex uses its default. */
  readonly effectiveHomePath: string | undefined;
  readonly continuationKey: string;
}

export const resolveCodexHomeLayout = Effect.fn("resolveCodexHomeLayout")(function* (
  config: Pick<CodexSettings, "homePath">,
): Effect.fn.Return<CodexHomeLayout, never, Path.Path> {
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  // Trim only to detect an unset path: a folder name may end in a space.
  const configured = config.homePath.trim().length > 0;
  const homePath = path.resolve(
    configured ? expandHomePath(config.homePath, home) : path.join(home, ".codex"),
  );
  return {
    homePath,
    effectiveHomePath: configured ? homePath : undefined,
    continuationKey: `codex:home:${homePath}`,
  };
});

export function codexContinuationIdentity(layout: CodexHomeLayout) {
  return {
    driverKind: ProviderDriverKind.make("codex"),
    continuationKey: layout.continuationKey,
  };
}
