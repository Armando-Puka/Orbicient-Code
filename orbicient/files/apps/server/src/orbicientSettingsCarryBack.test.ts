import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "./config.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import { readServerSettingsFromDisk } from "./serverSettings.ts";

const layer = Layer.mergeAll(
  ManagedPolicy.layerTest(),
  ServerConfig.layerTest(process.cwd(), { prefix: "orbicient-settings-carry-back-test-" }),
).pipe(Layer.provideMerge(NodeServices.layer));

// A settings file the first fork saved, with its names for T3's theme and default variant.
const FIRST_FORK_SETTINGS = `{
  "defaultTheme": "orbicient",
  "defaultModelSelection": {
    "instanceId": "opencode",
    "model": "anthropic/claude-sonnet",
    "options": [{ "id": "variant", "value": "orbicient:default" }]
  }
}`;

it.layer(layer)("a settings file the first fork saved", (it) => {
  it.effect("its theme is read under T3's id", () =>
    Effect.gen(function* () {
      const { settingsPath } = yield* ServerConfig.ServerConfig;
      yield* (yield* FileSystem.FileSystem).writeFileString(settingsPath, FIRST_FORK_SETTINGS);
      const settings = yield* readServerSettingsFromDisk;
      assert.strictEqual(settings.defaultTheme, "t3-chat");
    }),
  );

  it.effect("its default OpenCode variant is read under T3's id", () =>
    Effect.gen(function* () {
      const { settingsPath } = yield* ServerConfig.ServerConfig;
      yield* (yield* FileSystem.FileSystem).writeFileString(settingsPath, FIRST_FORK_SETTINGS);
      const settings = yield* readServerSettingsFromDisk;
      assert.deepStrictEqual(settings.defaultModelSelection?.options, [
        { id: "variant", value: "t3:default" },
      ]);
    }),
  );
});
