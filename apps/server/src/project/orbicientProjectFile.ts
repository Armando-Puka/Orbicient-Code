import type { ProjectReadFileInput, ProjectReadFileResult } from "@t3tools/contracts/project";
import { T3_PROJECT_FILE_NAME } from "@t3tools/contracts/t3ProjectFile";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

// Repositories set up under the first Orbicient fork carry orbicient.json in place of t3.json.
// It stays readable for good; Orbicient never renames files in the owner's repositories.
const ORBICIENT_PROJECT_FILE_NAME = "orbicient.json";

/** `t3Path` when that file exists; otherwise the first fork's file beside it, when that exists. */
export const projectFilePath = Effect.fn("orbicientProjectFile.path")(function* (t3Path: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const exists = (filePath: string) =>
    fileSystem.exists(filePath).pipe(Effect.orElseSucceed(() => false));
  if (!t3Path.endsWith(T3_PROJECT_FILE_NAME) || (yield* exists(t3Path))) return t3Path;
  const orbicientPath = t3Path.slice(0, -T3_PROJECT_FILE_NAME.length) + ORBICIENT_PROJECT_FILE_NAME;
  return (yield* exists(orbicientPath)) ? orbicientPath : t3Path;
});

/** Runs a `git show <ref>:<file>` read for T3's file, then for the first fork's when that fails. */
export const showProjectFile = <A extends { readonly exitCode: number }, E, R>(
  ref: string,
  show: (spec: string) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  show(`${ref}:${T3_PROJECT_FILE_NAME}`).pipe(
    Effect.filterOrElse(
      (result) => result.exitCode === 0,
      () => show(`${ref}:${ORBICIENT_PROJECT_FILE_NAME}`),
    ),
  );

/** Clients ask for the project's t3.json; this answers from orbicient.json when only that exists. */
export const withProjectFileFallback =
  <E, R>(
    readFile: (input: ProjectReadFileInput) => Effect.Effect<ProjectReadFileResult, E, R>,
  ): ((input: ProjectReadFileInput) => Effect.Effect<ProjectReadFileResult, E, R>) =>
  (input) =>
    readFile(input).pipe(
      Effect.filterOrElse(
        (result) => result.exists !== false || input.relativePath !== T3_PROJECT_FILE_NAME,
        (missing) =>
          readFile({ ...input, relativePath: ORBICIENT_PROJECT_FILE_NAME }).pipe(
            Effect.map((fallback) =>
              fallback.exists === false
                ? missing
                : { ...fallback, relativePath: input.relativePath },
            ),
          ),
      ),
    );
