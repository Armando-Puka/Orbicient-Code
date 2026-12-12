/** Worktrees use isolated .orbicient-dev state; ambient ORBICIENT_HOME could otherwise select the live userdata database. */

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

const WORKTREE_DEV_HOME = ".orbicient-dev";
// Worktrees made before the rename keep their dev state in `.t3`; it is still a dev home.
const LEGACY_WORKTREE_DEV_HOME = ".t3";

// Match worktrees/<name>; bare repos and GIT_COMMON_DIR need not use a directory named .git.
const pointsAtLinkedWorktree = (gitFileContents: string, path: Path.Path): boolean => {
  const gitdir = gitFileContents
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith("gitdir:"))
    ?.slice("gitdir:".length)
    .trim();
  if (gitdir === undefined || gitdir.length === 0) {
    return false;
  }
  const segments = path
    .normalize(gitdir.replaceAll("\\", "/"))
    .split(/[/\\]/)
    .filter((segment) => segment.length > 0);
  return segments.length >= 3 && segments.at(-2) === "worktrees";
};

export const resolveGitWorktreePath = Effect.fn("devHome.resolveGitWorktreePath")(function* (
  cwd: string,
): Effect.fn.Return<string | undefined, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  let directory = path.resolve(cwd);
  for (;;) {
    const gitPath = path.join(directory, ".git");
    const info = yield* fileSystem.stat(gitPath).pipe(Effect.option);
    if (Option.isSome(info)) {
      if (info.value.type !== "File") {
        return undefined;
      }
      const contents = yield* fileSystem
        .readFileString(gitPath)
        .pipe(Effect.orElseSucceed(() => ""));
      return pointsAtLinkedWorktree(contents, path) ? directory : undefined;
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      return undefined;
    }
    directory = parent;
  }
});

/**
 * Deliberately does not require the directory to exist yet: falling back
 * because it is missing would send callers at the shared home.
 */
export const resolveWorktreeOrbicientHome = Effect.fn("devHome.resolveWorktreeOrbicientHome")(
  function* (
    cwd: string,
  ): Effect.fn.Return<string | undefined, never, FileSystem.FileSystem | Path.Path> {
    const worktreePath = yield* resolveGitWorktreePath(cwd);
    if (worktreePath === undefined) {
      return undefined;
    }
    const path = yield* Path.Path;
    return path.join(worktreePath, WORKTREE_DEV_HOME);
  },
);

/** Whether `baseDir` is a linked worktree's own dev home, under its current or its old name. */
export const isWorktreeDevHome = Effect.fn("devHome.isWorktreeDevHome")(function* (
  baseDir: string,
): Effect.fn.Return<boolean, never, FileSystem.FileSystem | Path.Path> {
  const path = yield* Path.Path;
  const resolved = path.resolve(baseDir);
  const worktreePath = yield* resolveGitWorktreePath(resolved);
  return (
    worktreePath !== undefined &&
    [WORKTREE_DEV_HOME, LEGACY_WORKTREE_DEV_HOME].some(
      (name) => path.join(worktreePath, name) === resolved,
    )
  );
});
