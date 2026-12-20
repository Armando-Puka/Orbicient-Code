import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { applyBranding, formatFiles, loadBrandRules, regenerateCatalogs } from "./brand.ts";
import { installLockfileOnly, type LockfileInstall, pruneLockfile } from "./lockfile.ts";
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

export type CatalogGenerator = typeof regenerateCatalogs;

/**
 * Removals, branding, formatting the branded files, own files, patches, lockfile pruning, then
 * catalogs: patches live in formatted branded text and own files are never branded. Formatting and
 * regeneration need the tree's dependencies installed (see `withWorktree`). With `recordTrees`,
 * `patchedTree` is the tree after the patches and before regeneration.
 */
export const buildCandidate = Effect.fn("candidate.build")(function* (
  treeDir: string,
  layerDir: string,
  options: {
    regenerateCatalogs: boolean;
    generateCatalogs?: CatalogGenerator;
    recordTrees?: boolean;
    lockfileInstall?: LockfileInstall;
  },
) {
  const path = yield* Path.Path;
  const { removed, unmatched } = yield* removeLayerPaths(treeDir, layerDir);
  const rules = yield* loadBrandRules(path.join(layerDir, "orbicient/brand.json")).pipe(
    Effect.mapError(layerError("Cannot read the brand rules")),
  );
  const branded = yield* applyBranding(treeDir, rules).pipe(
    Effect.mapError(layerError("Branding failed")),
  );
  const formatConfig = path.join(yield* repoRoot(), "vite.config.ts");
  yield* formatFiles(treeDir, branded.changed, formatConfig).pipe(
    Effect.mapError(layerError("Formatting the branded files failed")),
  );
  const copied = yield* copyOwnFiles(treeDir, layerDir);
  const patches = yield* applyPatchSeries(treeDir, layerDir, {
    recordTrees: options.recordTrees ?? false,
  });
  const patchedTree = options.recordTrees ? yield* snapshotTree(treeDir) : undefined;
  const complete = patches.every((patch) => patch.result === "applied");
  const lockfile = complete
    ? yield* pruneLockfile(treeDir, options.lockfileInstall ?? installLockfileOnly)
    : { pruned: false, removed: 0 };
  const generate = options.generateCatalogs ?? regenerateCatalogs;
  const catalogs =
    options.regenerateCatalogs && complete
      ? yield* generate(treeDir, layerDir).pipe(
          Effect.mapError(layerError("Catalog regeneration failed")),
        )
      : [];
  return { removed, unmatched, branded, copied, patches, lockfile, patchedTree, catalogs };
});

/**
 * T3's tree with only the layer's removals and its lockfile step: the candidate build without
 * branding, own files or patches, so nothing the layer strips is installed or run.
 */
export const stripCandidate = Effect.fn("candidate.strip")(function* (
  treeDir: string,
  layerDir: string,
  lockfileInstall: LockfileInstall = installLockfileOnly,
) {
  const { removed, unmatched } = yield* removeLayerPaths(treeDir, layerDir);
  const lockfile = yield* pruneLockfile(treeDir, lockfileInstall);
  return { removed, unmatched, lockfile };
});

const COMPARED = [".", ":(exclude)orbicient"];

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

/** Writes the orbicient/ folder `commit` holds to `scratch`/layer, binary files included. */
export const extractLayer = Effect.fn("candidate.extractLayer")(function* (
  repo: string,
  commit: string,
  scratch: string,
) {
  const path = yield* Path.Path;
  const layerDir = path.join(scratch, "layer");
  // A private index lifts only orbicient/ out of the commit.
  const env = { GIT_INDEX_FILE: path.join(scratch, "index") };
  yield* gitOk(repo, ["read-tree", "--prefix=orbicient/", commit + ":orbicient"], undefined, env);
  yield* gitOk(repo, ["checkout-index", "-a", "--prefix=" + layerDir + "/"], undefined, env);
  return layerDir;
});

const SYNC_TRAILER = "Orbicient-T3-Base";

/** The trailer a sync commit carries in its message; `t3Commit` is the full id of its second parent. */
export const syncTrailer = (t3Commit: string) => `${SYNC_TRAILER}: ${t3Commit}`;

/**
 * The sync behind `commit` and its T3 parent: the nearest first-parent ancestor of `commit` (or
 * `commit` itself) whose sync trailer names its second parent. Pull request merges carry no
 * trailer, so they are never taken for syncs. Undefined when there is none; a trailer naming another
 * commit fails, since a sync written that way cannot be verified.
 */
export const layeredBase = Effect.fn("candidate.layeredBase")(function* (
  repo: string,
  commit: string,
) {
  const log = yield* gitOk(repo, [
    "log",
    "-z",
    "--first-parent",
    "--min-parents=2",
    `--format=%H %P%x1f%(trailers:key=${SYNC_TRAILER},valueonly,separator=%x20)`,
    commit,
    "--",
  ]);
  for (const record of log.split("\0")) {
    const [hashes = "", values = ""] = record.split("\x1f");
    const [sync, , t3Parent] = hashes.trim().split(" ");
    const named = values.trim().split(/\s+/).filter(Boolean);
    if (!sync || !t3Parent || named.length === 0) continue;
    if (named.includes(t3Parent)) return { sync, t3Parent };
    return yield* new LayerError({
      message: `${sync} carries ${SYNC_TRAILER}: ${named.join(" ")}, which does not match its second parent ${t3Parent}`,
    });
  }
  return undefined;
});

/**
 * Links `checkout`'s installed node_modules folders into `tree` at the same package paths, so the
 * catalog generator runs there. Workspace links inside them resolve to `checkout`'s sources.
 */
const linkDependencies = Effect.fn("candidate.linkDependencies")(function* (
  checkout: string,
  tree: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(path.join(checkout, "node_modules"))))
    return yield* new LayerError({
      message: `${checkout} has no installed dependencies, which catalog regeneration needs; install dependencies first (vp i)`,
    });
  const manifests = yield* gitOk(tree, ["ls-files", "-z", "--", ":(glob)**/package.json"]);
  const packageDirs = new Set([".", ...manifests.split("\0").filter(Boolean).map(path.dirname)]);
  const links: string[] = [];
  for (const dir of packageDirs) {
    const source = path.join(checkout, dir, "node_modules");
    const link = path.join(tree, dir, "node_modules");
    if (!(yield* fs.exists(source)) || (yield* fs.exists(link))) continue;
    yield* fs.symlink(source, link);
    links.push(link);
  }
  return links;
});

const unlinkAll = Effect.fn("candidate.unlinkAll")(function* (links: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem;
  yield* Effect.forEach(links, (link) => fs.remove(link).pipe(Effect.ignore), { discard: true });
});

/** Runs `use` with `checkout`'s installed dependencies linked into `tree`, and removes the links after. */
export const withLinkedDependencies = <A, E, R>(
  checkout: string,
  tree: string,
  use: Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.acquireRelease(linkDependencies(checkout, tree), unlinkAll).pipe(Effect.andThen(use)),
  );

/**
 * Runs `use` in a temporary detached worktree of `commit`, by default with `repo`'s dependencies
 * linked in. The links and the worktree are removed afterwards, also on failure.
 */
export const withWorktree = <A, E, R>(
  repo: string,
  commit: string,
  use: (dir: string) => Effect.Effect<A, E, R>,
  options: { linkDependencies?: boolean } = {},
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
      if (options.linkDependencies ?? true)
        yield* Effect.acquireRelease(linkDependencies(repo, dir), unlinkAll);
      return yield* use(dir);
    }),
  );
