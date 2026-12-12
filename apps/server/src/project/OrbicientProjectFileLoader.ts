import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { PROJECT_FILE_NAME, type OrbicientProjectFile } from "@orbicient/contracts";
import { readProjectFileText } from "@orbicient/shared/orbicientProjectFile";
import { OrbicientProjectFileFromJson } from "@orbicient/shared/orbicientProjectFile";

const decodeOrbicientProjectFileJson = Schema.decodeEffect(OrbicientProjectFileFromJson);

export class OrbicientProjectFileLoadError extends Schema.TaggedError<OrbicientProjectFileLoadError>()(
  "OrbicientProjectFileLoadError",
  {
    operation: Schema.Literals(["read", "decode"]),
    workspaceRoot: Schema.String,
    filePath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} the project file at ${this.filePath}.`;
  }
}

export class OrbicientProjectFileLoader extends Context.Service<
  OrbicientProjectFileLoader,
  {
    /** Never fails; missing/unreadable/invalid files return none, with warnings for invalid files. */
    readonly load: (workspaceRoot: string) => Effect.Effect<Option.Option<OrbicientProjectFile>>;
  }
>()("orbicient/project/OrbicientProjectFileLoader") {}

const logOrbicientProjectFileLoadError = (error: OrbicientProjectFileLoadError) =>
  Effect.logWarning(error).pipe(
    Effect.annotateLogs({
      operation: error.operation,
      workspaceRoot: error.workspaceRoot,
      filePath: error.filePath,
      errorTag: error._tag,
    }),
  );

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const load: OrbicientProjectFileLoader["Service"]["load"] = Effect.fn(
    "OrbicientProjectFileLoader.load",
  )(function* (workspaceRoot) {
    const found = yield* readProjectFileText(workspaceRoot).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.catchTags({
        PlatformError: (error) =>
          logOrbicientProjectFileLoadError(
            new OrbicientProjectFileLoadError({
              operation: "read",
              workspaceRoot,
              filePath: path.join(workspaceRoot, PROJECT_FILE_NAME),
              cause: error,
            }),
          ).pipe(Effect.as(Option.none<{ readonly filePath: string; readonly text: string }>())),
      }),
    );
    if (Option.isNone(found)) {
      return Option.none<OrbicientProjectFile>();
    }
    const { filePath } = found.value;
    return yield* decodeOrbicientProjectFileJson(found.value.text).pipe(
      Effect.asSome,
      Effect.catchTags({
        SchemaError: (error) =>
          logOrbicientProjectFileLoadError(
            new OrbicientProjectFileLoadError({
              operation: "decode",
              workspaceRoot,
              filePath,
              cause: error,
            }),
          ).pipe(Effect.as(Option.none<OrbicientProjectFile>())),
      }),
    );
  });

  return OrbicientProjectFileLoader.of({ load });
});

export const layer = Layer.effect(OrbicientProjectFileLoader, make);
