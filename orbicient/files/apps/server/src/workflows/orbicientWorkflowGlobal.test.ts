import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as WorkflowRuntime from "./WorkflowRuntime.ts";

it.effect("a workflow file written against the Orbicient global still loads", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "orbicient-workflow-" });
    const file = path.join(directory, "greet.ts");
    yield* fileSystem.writeFileString(
      file,
      `Orbicient.workflow("greet", { version: 1, payload: Schema.Struct({}), returns: Schema.String }, () =>
  Effect.succeed("hi"),
);
`,
    );
    const definitions = yield* WorkflowRuntime.loadDefinitions(file, 1);
    assert.deepStrictEqual(
      definitions.map((definition) => definition.name),
      ["greet"],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
