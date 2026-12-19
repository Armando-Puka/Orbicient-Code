import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { showProjectFile } from "./orbicientProjectFile.ts";
import * as T3ProjectFileLoader from "./T3ProjectFileLoader.ts";

const layerTest = WorkspaceFileSystem.layer.pipe(
  Layer.provide(
    Layer.succeed(
      KnownWorkspaces.KnownWorkspaces,
      KnownWorkspaces.KnownWorkspaces.of({
        contains: () => Effect.succeed(true),
        assertContains: () => Effect.void,
      }),
    ),
  ),
  Layer.provideMerge(WorkspaceEntries.layer),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(
    ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "orbicient-project-file-" }),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const workspaceWith = Effect.fn("workspaceWith")(function* (files: Record<string, string>) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "orbicient-project-" });
  for (const [name, contents] of Object.entries(files)) {
    yield* fileSystem.writeFileString(path.join(root, name), contents);
  }
  return root;
});

const ORBICIENT_FILE = JSON.stringify({ defaultThreadEnvMode: "worktree" });
const T3_FILE = JSON.stringify({ defaultThreadEnvMode: "local" });

it.layer(layerTest, { excludeTestServices: true })("Orbicient project file", (it) => {
  describe("read fallback", () => {
    it.effect("an orbicient.json project file is read", () =>
      Effect.gen(function* () {
        const loader = yield* T3ProjectFileLoader.make;
        const root = yield* workspaceWith({ "orbicient.json": ORBICIENT_FILE });
        const loaded = yield* loader.load(root);
        assert.deepStrictEqual(Option.getOrNull(loaded)?.defaultThreadEnvMode, "worktree");

        const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const read = yield* files.readFile({
          cwd: root,
          relativePath: "t3.json",
          allowMissing: true,
        });
        assert.strictEqual(read.contents, ORBICIENT_FILE);
        assert.strictEqual(read.relativePath, "t3.json");
        assert.notStrictEqual(read.exists, false);
      }),
    );

    it.effect("T3's file wins when both are there, and a missing pair stays missing", () =>
      Effect.gen(function* () {
        const loader = yield* T3ProjectFileLoader.make;
        const both = yield* workspaceWith({ "orbicient.json": ORBICIENT_FILE, "t3.json": T3_FILE });
        const loaded = yield* loader.load(both);
        assert.deepStrictEqual(Option.getOrNull(loaded)?.defaultThreadEnvMode, "local");

        const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const empty = yield* workspaceWith({});
        assert.isTrue(Option.isNone(yield* loader.load(empty)));
        const read = yield* files.readFile({
          cwd: empty,
          relativePath: "t3.json",
          allowMissing: true,
        });
        assert.strictEqual(read.exists, false);
      }),
    );
  });

  describe("showProjectFile", () => {
    it.effect("reads the first fork's file from a ref when T3's is not in it", () =>
      Effect.gen(function* () {
        const asked: Array<string> = [];
        const show = (spec: string) => {
          asked.push(spec);
          return Effect.succeed(
            spec.endsWith(":orbicient.json")
              ? { exitCode: 0, stdout: ORBICIENT_FILE }
              : { exitCode: 128, stdout: "" },
          );
        };
        const result = yield* showProjectFile("HEAD", show);
        assert.deepStrictEqual(result, { exitCode: 0, stdout: ORBICIENT_FILE });
        assert.deepStrictEqual(asked, ["HEAD:t3.json", "HEAD:orbicient.json"]);
      }),
    );
  });
});
