import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

/** T3 Code's own data folder name in the home folder; Orbicient never opens it. */
const T3_CODE_DATA_FOLDER_NAME = ".t3";

/** The configured data folder is T3 Code's own, which this app never opens. */
export class T3CodeDataFolderError extends Schema.TaggedError<T3CodeDataFolderError>()(
  "T3CodeDataFolderError",
  { baseDir: Schema.String },
) {
  override get message(): string {
    return `${this.baseDir} is T3 Code's data folder. Orbicient Code never opens it; choose another --base-dir or ORBICIENT_HOME.`;
  }
}

// Resolves the nearest existing ancestor, so a link above folders not yet created still counts.
const canonicalPath = (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  target: string,
): Effect.Effect<string> =>
  fs.realPath(target).pipe(
    Effect.catchReason("PlatformError", "NotFound", () => {
      const parent = path.dirname(target);
      return parent === target
        ? Effect.succeed(target)
        : canonicalPath(fs, path, parent).pipe(
            Effect.map((resolved) => path.join(resolved, path.basename(target))),
          );
    }),
    Effect.orElseSucceed(() => target),
  );

/** Fails when `baseDir` is T3 Code's data folder or inside it, through links and case-insensitive file systems too. */
export const refuseT3CodeDataFolder = Effect.fn("refuseT3CodeDataFolder")(function* (
  baseDir: string,
) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const home = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const comparable = (target: string) =>
    canonicalPath(fs, path, target).pipe(
      Effect.map((real) =>
        platform === "darwin" || platform === "win32" ? real.toLowerCase() : real,
      ),
    );
  const relative = path.relative(
    yield* comparable(path.join(home, T3_CODE_DATA_FOLDER_NAME)),
    yield* comparable(baseDir),
  );
  if (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  ) {
    return yield* new T3CodeDataFolderError({ baseDir });
  }
  return baseDir;
});
