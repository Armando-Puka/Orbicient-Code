import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { PROJECT_FILE_NAMES, OrbicientProjectFile } from "@orbicient/contracts";

import { fromLenientJson } from "./schemaJson.ts";

export const OrbicientProjectFileFromJson = fromLenientJson(OrbicientProjectFile);

const decodeOrbicientProjectFile = Schema.decodeExit(OrbicientProjectFileFromJson);

export function parseOrbicientProjectFile(contents: string): OrbicientProjectFile | null {
  const decoded = decodeOrbicientProjectFile(contents);
  return Exit.isSuccess(decoded) ? decoded.value : null;
}

/** Clients read t3.json only once orbicient.json came back absent; a pending or failed read never does. */
export function readsLegacyProjectFile(
  primary: { readonly exists?: boolean | undefined } | null | undefined,
): boolean {
  return primary?.exists === false;
}

/**
 * The text of the workspace root's project file, the first of `PROJECT_FILE_NAMES` that exists,
 * with its path. A missing file is none; any other read failure is the caller's.
 */
export const readProjectFileText = Effect.fn("readProjectFileText")(function* (
  workspaceRoot: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const fileName of PROJECT_FILE_NAMES) {
    const filePath = path.join(workspaceRoot, fileName);
    const text = yield* fileSystem.readFileString(filePath).pipe(
      Effect.asSome,
      Effect.catchTags({
        PlatformError: (error) =>
          error.reason._tag === "NotFound" ? Effect.succeedNone : Effect.fail(error),
      }),
    );
    if (Option.isSome(text)) return Option.some({ filePath, text: text.value });
  }
  return Option.none<{ readonly filePath: string; readonly text: string }>();
});
