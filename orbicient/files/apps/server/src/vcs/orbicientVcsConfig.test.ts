import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as VcsProjectConfig from "./VcsProjectConfig.ts";

const repoWith = Effect.fn("repoWith")(function* (configs: Record<string, string>) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "orbicient-vcs-" });
  for (const [folder, kind] of Object.entries(configs)) {
    yield* fileSystem.makeDirectory(path.join(root, folder), { recursive: true });
    yield* fileSystem.writeFileString(
      path.join(root, folder, "vcs.json"),
      JSON.stringify({ vcs: { kind } }),
    );
  }
  const nested = path.join(root, "src", "deep");
  yield* fileSystem.makeDirectory(nested, { recursive: true });
  return nested;
});

describe("Orbicient VCS config", () => {
  it.effect("a .orbicient/vcs.json written under the first fork is read", () =>
    Effect.gen(function* () {
      const config = yield* VcsProjectConfig.make;
      const cwd = yield* repoWith({ ".orbicient": "jj" });
      assert.strictEqual(yield* config.resolveKind({ cwd }), "jj");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("T3's .t3code/vcs.json wins in the same folder", () =>
    Effect.gen(function* () {
      const config = yield* VcsProjectConfig.make;
      const cwd = yield* repoWith({ ".orbicient": "jj", ".t3code": "git" });
      assert.strictEqual(yield* config.resolveKind({ cwd }), "git");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
