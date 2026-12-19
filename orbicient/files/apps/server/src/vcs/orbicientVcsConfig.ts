import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

/**
 * The VCS config to look for in `folder`: T3's `.t3code/vcs.json`, or the first Orbicient fork's
 * `.orbicient/vcs.json` when only that one is there. The first fork's file stays readable for good.
 */
export const vcsConfigCandidate = (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  folder: string,
): Effect.Effect<string> => {
  const t3Config = path.join(folder, ".t3code", "vcs.json");
  const orbicientConfig = path.join(folder, ".orbicient", "vcs.json");
  const exists = (file: string) => fileSystem.exists(file).pipe(Effect.orElseSucceed(() => false));
  return Effect.gen(function* () {
    if (yield* exists(t3Config)) return t3Config;
    return (yield* exists(orbicientConfig)) ? orbicientConfig : t3Config;
  });
};
