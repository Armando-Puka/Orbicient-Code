import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { CodexSettings } from "@t3tools/contracts/settings";

import { resolveCodexHomeLayout } from "./CodexHomeLayout.ts";

const decodeCodexSettingsValue = Schema.decodeSync(CodexSettings);

const decodeCodexSettings = (input: {
  readonly enabled?: boolean;
  readonly homePath?: string;
  readonly shadowHomePath?: string;
  readonly customModels?: readonly string[];
  readonly binaryPath?: string;
}): CodexSettings => decodeCodexSettingsValue(input);

const makeTempDir = Effect.fn("CodexHomeLayout.test.makeTempDir")(function* (prefix: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({ prefix });
});

it.layer(NodeServices.layer)("CodexHomeLayout", (it) => {
  it.effect("runs a second account in its own home, linking nothing from the main one", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const sharedHome = yield* makeTempDir("t3code-codex-shared-");
      yield* fileSystem.writeFileString(path.join(sharedHome, "auth.json"), "{}");
      yield* fileSystem.makeDirectory(path.join(sharedHome, "sessions"));
      const shadowRoot = yield* makeTempDir("t3code-codex-shadow-root-");
      const shadowHome = path.join(shadowRoot, "shadow");

      const layout = yield* resolveCodexHomeLayout(
        decodeCodexSettings({ homePath: sharedHome, shadowHomePath: shadowHome }),
      );
      expect(layout).toEqual({
        mode: "direct",
        sharedHomePath: shadowHome,
        effectiveHomePath: shadowHome,
        continuationKey: `codex:home:${shadowHome}`,
      });
      expect(yield* fileSystem.exists(shadowHome)).toBe(false);
    }),
  );
});
