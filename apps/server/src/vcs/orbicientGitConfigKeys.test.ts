import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import { orbicientConfigKey } from "./orbicientGitConfigKeys.ts";

const layerTest = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "orbicient-git-keys-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const repoWithConfig = Effect.fn("repoWithConfig")(function* (
  entries: ReadonlyArray<readonly [string, string]>,
) {
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const fileSystem = yield* FileSystem.FileSystem;
  const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "orbicient-git-keys-repo-" });
  const git = (args: ReadonlyArray<string>) =>
    driver.execute({ operation: "orbicientGitConfigKeys.test", cwd, args, timeoutMs: 10_000 });
  yield* git(["init", "--quiet"]);
  for (const [key, value] of entries) yield* git(["config", key, value]);
  return cwd;
});

it.layer(layerTest, { excludeTestServices: true })("Orbicient git config keys", (it) => {
  describe("branch keys the first fork wrote", () => {
    it.effect("are read under T3's names", () =>
      Effect.gen(function* () {
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const cwd = yield* repoWithConfig([
          ["branch.feature/x.orbicient-merge-base", "main"],
          ["branch.feature/x.orbicient-merge-base-ref", "refs/remotes/origin/main"],
          ["branch.feature/x.orbicient-pull-request", "https://example.invalid/pr/7"],
        ]);
        assert.strictEqual(
          yield* driver.readConfigValue(cwd, "branch.feature/x.t3-merge-base"),
          "main",
        );
        assert.strictEqual(
          yield* driver.readConfigValue(cwd, "branch.feature/x.t3-merge-base-ref"),
          "refs/remotes/origin/main",
        );
        assert.strictEqual(
          yield* driver.readConfigValue(cwd, "branch.feature/x.t3-pull-request"),
          "https://example.invalid/pr/7",
        );
      }),
    );

    it.effect("lose to T3's own value and leave other keys alone", () =>
      Effect.gen(function* () {
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const cwd = yield* repoWithConfig([
          ["branch.main.orbicient-merge-base", "old"],
          ["branch.main.t3-merge-base", "new"],
          ["branch.main.orbicient-remote", "elsewhere"],
        ]);
        assert.strictEqual(yield* driver.readConfigValue(cwd, "branch.main.t3-merge-base"), "new");
        assert.strictEqual(yield* driver.readConfigValue(cwd, "branch.main.remote"), null);
        assert.strictEqual(orbicientConfigKey("branch.main.remote"), "branch.main.remote");
        assert.strictEqual(
          orbicientConfigKey("branch.a.t3-merge-base.t3-pull-request"),
          "branch.a.t3-merge-base.orbicient-pull-request",
        );
      }),
    );
  });
});
