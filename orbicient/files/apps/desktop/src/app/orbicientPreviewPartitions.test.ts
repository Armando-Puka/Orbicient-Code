import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { copyBackPreviewPartitions } from "./orbicientPreviewPartitions.ts";

const write = Effect.fn("write")(function* (file: string, contents: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* fs.writeFileString(file, contents);
});

it.effect("preview sign-ins and accepted certificates come back under T3's partition names", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const userDataPath = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-partitions-" });
    const partitions = path.join(userDataPath, "Partitions");
    const old = path.join(partitions, "orbicient-preview-abc");
    yield* write(path.join(old, "Cookies"), "signed in");
    yield* write(path.join(old, "Local Storage", "leveldb", "000003.log"), "storage");
    yield* write(path.join(old, "orbicient-certificate-approvals.json"), '["dev.local"]');
    yield* write(path.join(old, "Code Cache", "js", "index"), "cache");
    yield* write(path.join(old, "Cache", "Cache_Data", "data_0"), "cache");
    yield* write(path.join(partitions, "orbicient-preview-taken", "Cookies"), "old");
    yield* write(path.join(partitions, "t3code-preview-taken", "Cookies"), "newer");
    yield* write(path.join(partitions, "other", "Cookies"), "unrelated");

    yield* copyBackPreviewPartitions(userDataPath);
    yield* copyBackPreviewPartitions(userDataPath);

    const copied = path.join(partitions, "t3code-preview-abc");
    assert.equal(yield* fs.readFileString(path.join(copied, "Cookies")), "signed in");
    assert.equal(
      yield* fs.readFileString(path.join(copied, "Local Storage", "leveldb", "000003.log")),
      "storage",
    );
    assert.equal(
      yield* fs.readFileString(path.join(copied, "t3code-certificate-approvals.json")),
      '["dev.local"]',
    );
    assert.isFalse(yield* fs.exists(path.join(copied, "Code Cache")));
    assert.isFalse(yield* fs.exists(path.join(copied, "Cache")));
    assert.isTrue(yield* fs.exists(path.join(old, "orbicient-certificate-approvals.json")));
    assert.equal(
      yield* fs.readFileString(path.join(partitions, "t3code-preview-taken", "Cookies")),
      "newer",
    );
    assert.deepStrictEqual((yield* fs.readDirectory(partitions)).toSorted(), [
      "orbicient-preview-abc",
      "orbicient-preview-taken",
      "other",
      "t3code-preview-abc",
      "t3code-preview-taken",
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("a profile without partitions starts as before", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const userDataPath = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-partitions-" });
    yield* copyBackPreviewPartitions(userDataPath);
    assert.deepStrictEqual(yield* fs.readDirectory(userDataPath), []);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("a value deleted after the carry-back stays deleted on the next start", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const userDataPath = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-partitions-" });
    const partitions = path.join(userDataPath, "Partitions");
    yield* write(path.join(partitions, "orbicient-preview-abc", "Cookies"), "signed in");

    yield* copyBackPreviewPartitions(userDataPath);
    const copied = path.join(partitions, "t3code-preview-abc");
    assert.isTrue(yield* fs.exists(copied));
    yield* fs.remove(copied, { recursive: true });
    yield* copyBackPreviewPartitions(userDataPath);

    assert.isFalse(yield* fs.exists(copied));
    assert.isTrue(yield* fs.exists(path.join(partitions, "orbicient-preview-abc", "Cookies")));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
