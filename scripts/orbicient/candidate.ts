import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { applyBranding, loadBrandRules, regenerateCatalogs } from "./brand.ts";
import {
  LayerError,
  applyPatchSeries,
  copyOwnFiles,
  git,
  gitOk,
  removeLayerPaths,
} from "./layer.ts";

export const repoRoot = Effect.fn("candidate.repoRoot")(function* () {
  const path = yield* Path.Path;
  return yield* path.fromFileUrl(new URL("../..", import.meta.url));
});

const layerError = (what: string) => (error: unknown) =>
  new LayerError({
    message: what + ": " + (error instanceof Error ? error.message : String(error)),
  });

/**
 * Turns a T3 tree into the Orbicient tree: removals, branding, own files, patches, then catalog
 * regeneration. Patches and refresh diffs therefore live in branded text, and own files are never
 * branded. Regeneration needs the tree's dependencies installed, so callers without them skip it.
 */
export const buildCandidate = Effect.fn("candidate.build")(function* (
  treeDir: string,
  layerDir: string,
  options: { regenerateCatalogs: boolean; recordTrees?: boolean },
) {
  const path = yield* Path.Path;
  const removed = yield* removeLayerPaths(treeDir, layerDir);
  const rules = yield* loadBrandRules(path.join(layerDir, "orbicient/brand.json")).pipe(
    Effect.mapError(layerError("Cannot read the brand rules")),
  );
  const branded = yield* applyBranding(treeDir, rules).pipe(
    Effect.mapError(layerError("Branding failed")),
  );
  const copied = yield* copyOwnFiles(treeDir, layerDir);
  const patches = yield* applyPatchSeries(treeDir, layerDir, {
    recordTrees: options.recordTrees ?? false,
  });
  const complete = patches.every((patch) => patch.result === "applied");
  const catalogs =
    options.regenerateCatalogs && complete
      ? yield* regenerateCatalogs(treeDir).pipe(
          Effect.mapError(layerError("Catalog regeneration failed")),
        )
      : [];
  return { removed, branded, copied, patches, catalogs };
});

// Verify and refresh build in a worktree without installed dependencies, so catalogs are not
// regenerated there and are left out of every comparison; `vp run i18n:check` covers them.
export const NOT_COMPARED =
  "orbicient/ and the translation catalogs (vp run i18n:check covers those) are not compared";
const COMPARED = [
  ".",
  ":(exclude)orbicient",
  ...["web", "mobile", "desktop"].map(
    (app) => `:(exclude,glob)apps/${app}/src/i18n/translations/*.json`,
  ),
];

export type ChangedPath = { status: "added" | "deleted" | "modified"; file: string };

/** Paths that differ from tree `from` to tree `to`, outside what is never compared. */
export const changedPaths = Effect.fn("candidate.changedPaths")(function* (
  repo: string,
  from: string,
  to: string,
) {
  const out = yield* gitOk(repo, [
    "diff-tree",
    "-r",
    "-z",
    "--no-renames",
    "--name-status",
    from,
    to,
    "--",
    ...COMPARED,
  ]);
  const fields = out.split("\0").filter(Boolean);
  const changed: ChangedPath[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const letter = fields[index];
    const status = letter === "A" ? "added" : letter === "D" ? "deleted" : "modified";
    changed.push({ status, file: fields[index + 1]! });
  }
  return changed;
});

/** Stages everything in a worktree and returns its tree id. */
export const snapshotTree = (dir: string) =>
  gitOk(dir, ["add", "-A"]).pipe(
    Effect.andThen(gitOk(dir, ["write-tree"])),
    Effect.map((out) => out.trim()),
  );

const hasPath = (repo: string, commit: string, file: string) =>
  git(repo, ["cat-file", "-e", commit + ":" + file]).pipe(Effect.map(({ exit }) => exit === 0));

/**
 * The sync behind `commit` and its T3 parent: the nearest first-parent ancestor of `commit` (or
 * `commit` itself) with two parents that holds the layer while its second parent does not. That
 * skips pull request merges (both sides hold the layer) and merges from before the layer existed.
 * Undefined when there is none.
 */
export const layeredBase = Effect.fn("candidate.layeredBase")(function* (
  repo: string,
  commit: string,
) {
  const merges = yield* gitOk(repo, [
    "rev-list",
    "--first-parent",
    "--min-parents=2",
    commit,
    "--",
  ]);
  for (const sync of merges.split("\n").filter(Boolean)) {
    if (!(yield* hasPath(repo, sync, "orbicient/layer.json"))) continue;
    const t3Parent = (yield* gitOk(repo, ["rev-parse", "--verify", sync + "^2"])).trim();
    if (yield* hasPath(repo, t3Parent, "orbicient")) continue;
    return { sync, t3Parent };
  }
  return undefined;
});

/** Runs `use` in a temporary detached worktree of `commit`; the worktree is removed afterwards, also on failure. */
export const withWorktree = <A, E, R>(
  repo: string,
  commit: string,
  use: (dir: string) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-candidate-" });
      yield* Effect.acquireRelease(
        // The repo's hooks would run against a tree without dependencies.
        gitOk(repo, [
          "-c",
          "core.hooksPath=/dev/null",
          "worktree",
          "add",
          "-q",
          "--detach",
          dir,
          commit,
        ]),
        () =>
          git(repo, ["worktree", "remove", "--force", "--force", dir]).pipe(
            Effect.andThen(git(repo, ["worktree", "prune"])),
            Effect.ignore,
          ),
      );
      return yield* use(dir);
    }),
  );
