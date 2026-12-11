import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import * as DesktopPreReadyFileSystem from "./DesktopPreReadyFileSystem.ts";
import {
  clearStaleGpuCaches,
  movePreviewPartitions,
  resolveUserDataPath,
} from "./DesktopUserData.ts";

it.effect.each([
  { isDevelopment: false, expected: "orbicient" },
  { isDevelopment: true, expected: "orbicient-dev" },
])(
  "uses Orbicient's own $expected profile and reads nothing from T3 Code's profiles",
  ({ isDevelopment, expected }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-profile-" });
      const t3Profiles = ["t3code", "t3code-v2", "t3code-dev", "T3 Code (Alpha)", "T3 Code (Dev)"];
      for (const t3Profile of t3Profiles) {
        yield* fs.makeDirectory(path.join(directory, t3Profile), { recursive: true });
        yield* fs.writeFileString(path.join(directory, t3Profile, "Local State"), "T3 Code keys");
      }

      const userDataPath = yield* resolveUserDataPath({
        appDataDirectory: directory,
        isDevelopment,
      });

      assert.equal(userDataPath, path.join(directory, expected));
      assert.isFalse(yield* fs.exists(userDataPath));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const gpuCacheDirectories = [
  "GPUCache",
  "GrShaderCache",
  "ShaderCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GPUPersistentCache",
];

it.effect.each([
  { profile: "written by Electron 44.10.0", marker: "44.10.0" },
  { profile: "with no recorded Electron version", marker: undefined },
])("clears GPU caches $profile once when Electron 44.10.1 starts", ({ marker }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const userDataPath = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-gpu-cache-" });
    for (const name of gpuCacheDirectories) {
      yield* fs.makeDirectory(path.join(userDataPath, name), { recursive: true });
      yield* fs.writeFileString(path.join(userDataPath, name, "data_0"), "44.10.0 shaders");
    }
    yield* fs.makeDirectory(path.join(userDataPath, "Local Storage"), { recursive: true });
    yield* fs.writeFileString(path.join(userDataPath, "Local Storage", "LOCK"), "profile");
    yield* fs.writeFileString(path.join(userDataPath, "Local State"), "profile");
    if (marker !== undefined) {
      yield* fs.writeFileString(path.join(userDataPath, "gpu-cache-electron-version"), marker);
    }

    yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });

    const survivingCaches: Array<string> = [];
    for (const name of gpuCacheDirectories) {
      if (yield* fs.exists(path.join(userDataPath, name))) survivingCaches.push(name);
    }
    assert.deepStrictEqual(survivingCaches, []);
    assert.equal(
      yield* fs.readFileString(path.join(userDataPath, "Local Storage", "LOCK")),
      "profile",
    );
    assert.equal(yield* fs.readFileString(path.join(userDataPath, "Local State")), "profile");

    yield* fs.makeDirectory(path.join(userDataPath, "GPUCache"));
    yield* fs.writeFileString(path.join(userDataPath, "GPUCache", "data_0"), "44.10.1 shaders");
    yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });
    assert.equal(
      yield* fs.readFileString(path.join(userDataPath, "GPUCache", "data_0")),
      "44.10.1 shaders",
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps GPU caches built on the first launch of a fresh install", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const appData = yield* fs.makeTempDirectoryScoped({ prefix: "t3-v2-fresh-" });
    const userDataPath = path.join(appData, "t3code-v2");

    yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });
    yield* fs.makeDirectory(path.join(userDataPath, "GPUCache"));
    yield* fs.writeFileString(path.join(userDataPath, "GPUCache", "data_0"), "44.10.1 shaders");
    yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });

    assert.equal(
      yield* fs.readFileString(path.join(userDataPath, "GPUCache", "data_0")),
      "44.10.1 shaders",
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("retries on the next launch when a GPU cache cannot be removed", () =>
  Effect.gen(function* () {
    const writes: Array<string> = [];
    const fileSystem = FileSystem.makeNoop({
      remove: (path) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "remove",
            pathOrDescriptor: path,
          }),
        ),
      writeFileString: (path) =>
        Effect.sync(() => {
          writes.push(path);
        }),
    });

    yield* clearStaleGpuCaches({ userDataPath: "/profile", electronVersion: "44.10.1" }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    );

    assert.deepStrictEqual(writes, []);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "moves Partitions/t3code-preview-* folders to orbicient-preview-* before sessions open, skipping a target that exists",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const userDataPath = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-partitions-" });
      const partitions = path.join(userDataPath, "Partitions");
      const write = (folder: string, contents: string) =>
        fs
          .makeDirectory(path.join(partitions, folder), { recursive: true })
          .pipe(
            Effect.andThen(fs.writeFileString(path.join(partitions, folder, "Cookies"), contents)),
          );
      yield* write("t3code-preview-f051bb2c68cb7b2fe969", "signed in");
      yield* write("t3code-preview-profile-78f0be89237d77f7a70e", "profile sign-in");
      yield* write("t3code-preview-78f0be89237d77f7a70e", "old sign-in");
      yield* write("orbicient-preview-78f0be89237d77f7a70e", "newer sign-in");
      yield* write("someone-else", "other partition");
      const approvals = (folder: string, name: string) => path.join(partitions, folder, name);
      yield* fs.writeFileString(
        approvals("t3code-preview-f051bb2c68cb7b2fe969", "t3code-certificate-approvals.json"),
        "trusted dev cert",
      );

      yield* movePreviewPartitions({ userDataPath });

      const read = (folder: string) => fs.readFileString(path.join(partitions, folder, "Cookies"));
      assert.equal(yield* read("orbicient-preview-f051bb2c68cb7b2fe969"), "signed in");
      assert.equal(
        yield* read("orbicient-preview-profile-78f0be89237d77f7a70e"),
        "profile sign-in",
      );
      assert.equal(yield* read("orbicient-preview-78f0be89237d77f7a70e"), "newer sign-in");
      assert.equal(yield* read("t3code-preview-78f0be89237d77f7a70e"), "old sign-in");
      assert.equal(yield* read("someone-else"), "other partition");
      assert.equal(
        yield* fs.readFileString(
          approvals(
            "orbicient-preview-f051bb2c68cb7b2fe969",
            "orbicient-certificate-approvals.json",
          ),
        ),
        "trusted dev cert",
      );
      assert.isFalse(
        yield* fs.exists(
          approvals("orbicient-preview-f051bb2c68cb7b2fe969", "t3code-certificate-approvals.json"),
        ),
      );
      assert.isFalse(
        yield* fs.exists(path.join(partitions, "t3code-preview-f051bb2c68cb7b2fe969")),
      );
      assert.isFalse(
        yield* fs.exists(path.join(partitions, "t3code-preview-profile-78f0be89237d77f7a70e")),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("leaves a profile without a Partitions folder alone", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const userDataPath = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-partitions-" });

    yield* movePreviewPartitions({ userDataPath });

    assert.isFalse(yield* fs.exists(path.join(userDataPath, "Partitions")));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "moves preview partitions through the synchronous file system the desktop start uses",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const userDataPath = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-partitions-" });
      const legacy = path.join(userDataPath, "Partitions", "t3code-preview-f051bb2c68cb7b2fe969");
      yield* fs.makeDirectory(legacy, { recursive: true });
      yield* fs.writeFileString(path.join(legacy, "t3code-certificate-approvals.json"), "[]");

      yield* movePreviewPartitions({ userDataPath }).pipe(
        Effect.provide(DesktopPreReadyFileSystem.layer),
      );

      const moved = path.join(userDataPath, "Partitions", "orbicient-preview-f051bb2c68cb7b2fe969");
      assert.equal(
        yield* fs.readFileString(path.join(moved, "orbicient-certificate-approvals.json")),
        "[]",
      );
      assert.isFalse(yield* fs.exists(legacy));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
