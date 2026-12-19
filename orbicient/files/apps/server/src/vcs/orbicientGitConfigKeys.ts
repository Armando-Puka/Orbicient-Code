import * as Effect from "effect/Effect";

// The first Orbicient fork wrote these branch keys into the owner's repositories under its own
// name. They stay readable for good; Orbicient never rewrites the owner's git config.
const RENAMED_BRANCH_KEY = /^(branch\..+)\.t3-(merge-base|merge-base-ref|pull-request)$/u;

/** The first fork's name for a branch key this build reads, or `key` itself for any other key. */
export const orbicientConfigKey = (key: string): string =>
  key.replace(RENAMED_BRANCH_KEY, "$1.orbicient-$2");

/** Reads the first fork's key when T3's is unset. */
export const withOrbicientConfigKeys =
  <E, R>(
    read: (cwd: string, key: string) => Effect.Effect<string | null, E, R>,
  ): ((cwd: string, key: string) => Effect.Effect<string | null, E, R>) =>
  (cwd, key) =>
    read(cwd, key).pipe(
      Effect.flatMap((value) => {
        const fallback = orbicientConfigKey(key);
        return value !== null || fallback === key ? Effect.succeed(value) : read(cwd, fallback);
      }),
    );
