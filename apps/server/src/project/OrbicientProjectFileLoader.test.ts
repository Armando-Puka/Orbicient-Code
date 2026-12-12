import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, describe, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as OrbicientProjectFileLoader from "./OrbicientProjectFileLoader.ts";

const layerTest = Layer.empty.pipe(
  Layer.provideMerge(OrbicientProjectFileLoader.layer),
  Layer.provideMerge(NodeServices.layer),
);

const makeTempDir = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({
    prefix: "t3code-project-file-",
  });
});

const writeProjectFile = Effect.fn("writeProjectFile")(function* (
  cwd: string,
  contents: string,
  fileName = "t3.json",
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fileSystem.writeFileString(path.join(cwd, fileName), contents).pipe(Effect.orDie);
});

it.layer(layerTest)("OrbicientProjectFileLoader", (it) => {
  describe("load", () => {
    it.effect("reads orbicient.json first and t3.json when it is absent", () =>
      Effect.gen(function* () {
        const loader = yield* OrbicientProjectFileLoader.OrbicientProjectFileLoader;
        const cwd = yield* makeTempDir;
        const scripts = (name: string) => JSON.stringify({ scripts: [{ name, command: "echo" }] });
        yield* writeProjectFile(cwd, scripts("from t3.json"));

        const fromLegacy = yield* loader.load(cwd);
        yield* writeProjectFile(cwd, scripts("from orbicient.json"), "orbicient.json");
        const fromCurrent = yield* loader.load(cwd);

        expect(Option.getOrThrow(fromLegacy).scripts?.[0]?.name).toBe("from t3.json");
        expect(Option.getOrThrow(fromCurrent).scripts?.[0]?.name).toBe("from orbicient.json");
      }),
    );

    it.effect("returns none for malformed JSON without failing", () =>
      Effect.gen(function* () {
        const loader = yield* OrbicientProjectFileLoader.OrbicientProjectFileLoader;
        const cwd = yield* makeTempDir;
        yield* writeProjectFile(cwd, "{ not json");

        const loaded = yield* loader.load(cwd);

        expect(Option.isNone(loaded)).toBe(true);
      }),
    );
  });
});
