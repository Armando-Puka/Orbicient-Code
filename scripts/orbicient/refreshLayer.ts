#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import {
  type CatalogGenerator,
  buildCandidate,
  changedPaths,
  layeredBase,
  repoRoot,
  snapshotTree,
  withWorktree,
} from "./candidate.ts";
import { LayerError, gitOk, readLayerManifest, readPatchSeries } from "./layer.ts";

export type RefreshReport = {
  /** Own files copied back into (or removed from) orbicient/files. */
  ownFiles: string[];
  /** Patches rewritten, each with the changed files it took in. */
  patches: Array<{ name: string; files: string[] }>;
  /** Changed files no layer step writes. */
  unowned: string[];
  /** The patch appended for the unowned changes, when asked for and there were any. */
  newPatch: string | undefined;
  /** Patches the hand edits fully undid, deleted and taken out of the series. */
  dropped: string[];
};

const fail = (message: string) => Effect.fail(new LayerError({ message }));

/** The working tree, untracked files included, as a tree id. Uses a copy of the index so the caller's stays as it is. */
const workingTree = Effect.fn("refreshLayer.workingTree")(function* (repo: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-refresh-" });
  const env = { GIT_INDEX_FILE: path.join(scratch, "index") };
  const index = (yield* gitOk(repo, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  ])).trim();
  if (yield* fs.exists(index)) {
    yield* fs.copyFile(index, env.GIT_INDEX_FILE);
    // Git rechecks files stamped no earlier than its index; a fresh mtime on the copy would
    // hide an edit made in the same second as the checkout.
    const stamped = (yield* fs.stat(index)).mtime;
    if (Option.isSome(stamped)) yield* fs.utimes(env.GIT_INDEX_FILE, stamped.value, stamped.value);
  }
  yield* gitOk(repo, ["add", "-A"], undefined, env);
  return (yield* gitOk(repo, ["write-tree"], undefined, env)).trim();
});

/** `base` with `files` taken from `source`, written through the worktree's own index. */
const replaceFiles = Effect.fn("refreshLayer.replaceFiles")(function* (
  worktree: string,
  base: string,
  source: string,
  files: ReadonlyArray<string>,
) {
  yield* gitOk(worktree, ["read-tree", base]);
  for (const file of files) {
    const entry = (yield* gitOk(worktree, ["ls-tree", "-z", source, "--", file])).split("\0")[0];
    if (entry) {
      const [mode, , blob] = entry.split("\t")[0]!.split(" ");
      yield* gitOk(worktree, ["update-index", "--add", "--cacheinfo", `${mode},${blob},${file}`]);
    } else {
      yield* gitOk(worktree, ["update-index", "--force-remove", "--", file]);
    }
  }
  return (yield* gitOk(worktree, ["write-tree"])).trim();
});

const diffTrees = (worktree: string, from: string, to: string) =>
  gitOk(worktree, ["diff-tree", "-r", "-p", "--binary", "--full-index", "--no-renames", from, to]);

/**
 * Turns hand edits in the working tree back into layer data. Each changed file goes to the last
 * layer step that writes it: a patch (rewritten against the tree just before it), else an own
 * file. Anything else is listed as unowned, or appended as patch `newPatch` when given. A patch
 * left empty is dropped. Only orbicient/ in the working tree is written.
 */
export const refreshLayer = Effect.fn("refreshLayer")(function* (
  options: { repo?: string; newPatch?: string; generateCatalogs?: CatalogGenerator } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repo = options.repo ?? (yield* repoRoot());
  const base = yield* layeredBase(repo, "HEAD");
  if (!base) return yield* fail("HEAD is not layered: there is no T3 parent to refresh against");
  const manifest = yield* readLayerManifest(repo);
  const { seriesFile, names } = yield* readPatchSeries(repo);
  const patchDir = path.dirname(seriesFile);
  const { newPatch } = options;
  if (newPatch !== undefined) {
    if (!/^[\w.-]+\.patch$/.test(newPatch))
      return yield* fail("A new patch name is a plain file name ending in .patch: " + newPatch);
    if (names.includes(newPatch) || (yield* fs.exists(path.join(patchDir, newPatch))))
      return yield* fail("Patch " + newPatch + " already exists");
  }

  const writes = yield* Effect.scoped(
    Effect.gen(function* () {
      const working = yield* workingTree(repo);
      return yield* withWorktree(repo, base.t3Parent, (tree) =>
        Effect.gen(function* () {
          const build = yield* buildCandidate(tree, repo, {
            regenerateCatalogs: true,
            ...(options.generateCatalogs ? { generateCatalogs: options.generateCatalogs } : {}),
            recordTrees: true,
          });
          const broken = build.patches.find((patch) => patch.result !== "applied");
          if (broken)
            return yield* fail(
              `Patch ${broken.name} does not apply (${broken.result}); fix it before refreshing`,
            );
          const patches = build.patches.map((patch) => ({ name: patch.name, ...patch.trees! }));
          const final = yield* snapshotTree(tree);

          const lastWriter = new Map<string, number>();
          for (const [index, patch] of patches.entries())
            for (const file of (yield* gitOk(tree, [
              "diff-tree",
              "-r",
              "-z",
              "--no-renames",
              "--name-only",
              patch.before,
              patch.after,
            ])).split("\0"))
              if (file) lastWriter.set(file, index);
          const own = new Set(build.copied);

          const byPatch = new Map<number, string[]>();
          const ownFiles: string[] = [];
          const unowned: string[] = [];
          for (const { file } of yield* changedPaths(repo, final, working)) {
            const index = lastWriter.get(file);
            if (index !== undefined) byPatch.set(index, [...(byPatch.get(index) ?? []), file]);
            else if (own.has(file)) ownFiles.push(file);
            else unowned.push(file);
          }
          for (const [index, patch] of build.patches.entries())
            if (patch.contextMoved && !byPatch.has(index)) byPatch.set(index, []);

          const patchTexts: Array<{ name: string; files: string[]; text: string }> = [];
          for (const index of [...byPatch.keys()].sort((a, b) => a - b)) {
            const patch = patches[index]!;
            const files = byPatch.get(index)!;
            const rewritten = yield* replaceFiles(tree, patch.after, working, files);
            patchTexts.push({
              name: patch.name,
              files,
              text: yield* diffTrees(tree, patch.before, rewritten),
            });
          }
          let appended: { name: string; text: string } | undefined;
          if (newPatch !== undefined && unowned.length > 0) {
            // The new patch applies after the series and before catalog regeneration.
            const patched = build.patchedTree!;
            const rewritten = yield* replaceFiles(tree, patched, working, unowned);
            appended = { name: newPatch, text: yield* diffTrees(tree, patched, rewritten) };
          }
          return { ownFiles, unowned, patchTexts, appended };
        }),
      );
    }),
  );

  const ownDir = path.join(repo, manifest.ownFilesDir);
  for (const file of writes.ownFiles) {
    const source = path.join(repo, file);
    const target = path.join(ownDir, file);
    if (yield* fs.exists(source)) {
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.copyFile(source, target);
    } else {
      yield* fs.remove(target);
    }
  }
  const kept = writes.patchTexts.filter(({ text }) => text !== "");
  const dropped = writes.patchTexts.filter(({ text }) => text === "").map(({ name }) => name);
  for (const { name, text } of kept) yield* fs.writeFileString(path.join(patchDir, name), text);
  for (const name of dropped) yield* fs.remove(path.join(patchDir, name));
  if (dropped.length > 0 || writes.appended) {
    const series = (yield* fs.readFileString(seriesFile))
      .split("\n")
      .filter((line) => !dropped.includes(line.trim()));
    if (series.at(-1) === "") series.pop();
    if (writes.appended) series.push(writes.appended.name);
    yield* fs.writeFileString(seriesFile, series.map((line) => line + "\n").join(""));
  }
  if (writes.appended)
    yield* fs.writeFileString(path.join(patchDir, writes.appended.name), writes.appended.text);
  const report: RefreshReport = {
    ownFiles: writes.ownFiles,
    patches: kept.map(({ name, files }) => ({ name, files })),
    unowned: writes.unowned,
    newPatch: writes.appended?.name,
    dropped,
  };
  return report;
});

const command = Command.make(
  "orbicient-refresh",
  {
    newPatch: Flag.String("new-patch").pipe(
      Flag.withDescription("Append the changes no layer step owns as this new patch."),
      Flag.optional,
    ),
  },
  ({ newPatch }) =>
    refreshLayer(
      Option.match(newPatch, { onNone: () => ({}), onSome: (name) => ({ newPatch: name }) }),
    ).pipe(
      Effect.flatMap((report) =>
        Effect.gen(function* () {
          for (const file of report.ownFiles) yield* Console.log("own file   " + file);
          for (const { name, files } of report.patches)
            yield* Console.log(
              "patch      " +
                name +
                (files.length > 0 ? ": " + files.join(", ") : ": context refreshed"),
            );
          for (const name of report.dropped)
            yield* Console.log("dropped    " + name + ": the hand edits undid it");
          if (report.newPatch) yield* Console.log("new patch  " + report.newPatch);
          for (const file of report.unowned)
            yield* Console.log((report.newPatch ? "  took in " : "unowned    ") + file);
          if (report.unowned.length > 0 && !report.newPatch)
            yield* Console.log(
              "Unowned changes stay out of the layer; pass --new-patch <name> to keep them.",
            );
        }),
      ),
      Effect.catch((error) =>
        Console.error("orbicient:refresh failed: " + error.message).pipe(
          Effect.andThen(Effect.sync(() => (process.exitCode = 1))),
        ),
      ),
    ),
).pipe(
  Command.withDescription(
    "Write hand edits in the working tree back into orbicient/ files and patches.",
  ),
);

if (import.meta.main)
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
