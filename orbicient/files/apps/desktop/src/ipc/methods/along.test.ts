import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AlongRequest } from "@t3tools/contracts/along";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { makeAlongReader } from "./along.ts";

it.effect("returns no audio when Along is not installed and leaves the home untouched", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped();
    const speak = yield* makeAlongReader(home);
    assert.isNull(yield* speak({ voice: "af_heart", text: "A local sentence." }));
    assert.deepEqual(yield* fs.readDirectory(home), []);
  }).pipe(Effect.provide(NodeServices.layer)),
);
it("limits the renderer to known voices and bounded text", () => {
  const accepts = Schema.is(AlongRequest);
  assert.isFalse(accepts({ voice: "../file", text: "Hello." }));
  assert.isFalse(accepts({ voice: "bf_emma", text: "a".repeat(481) }));
  assert.isFalse(accepts({ voice: "af_heart", text: "" }));
  assert.isTrue(accepts({ voice: "am_michael", text: "Read this." }));
});
