#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { Argument, Command } from "effect/cli";
import {
  type CatalogGenerator,
  buildCandidate,
  changedPaths,
  layeredBase,
  repoRoot,
  snapshotTree,
  withWorktree,
} from "./candidate.ts";
import { loadBrandRules, matchesAny } from "./brand.ts";
import { LayerError, gitOk, readLayerManifest, readPatchSeries } from "./layer.ts";

const DESCRIBE = {
  added: "not in T3 parent + layer",
  deleted: "missing; T3 parent + layer has it",
  modified: "differs from T3 parent + layer",
};

/**
 * Rebuilds `commit`'s T3 parent with the layer `commit` holds and compares it with `commit`'s tree.
 * A commit with no sync on its first-parent line is reported as not layered, never as equal.
 */
export const verifyLayer = Effect.fn("verifyLayer")(function* (
  commit: string,
  options: { repo?: string; generateCatalogs?: CatalogGenerator } = {},
) {
  const repo = options.repo ?? (yield* repoRoot());
  const base = yield* layeredBase(repo, commit);
  if (!base)
    return {
      layered: false,
      equal: false,
      differences: [
        commit +
          " is not layered: no sync on its first-parent line (a commit whose Orbicient-T3-Base trailer names its second parent)",
      ],
    };
  const differences = yield* Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-layer-" });
      const layerDir = path.join(scratch, "layer");
      // A private index lifts only orbicient/ out of the commit, binary files included.
      const env = { GIT_INDEX_FILE: path.join(scratch, "index") };
      yield* gitOk(
        repo,
        ["read-tree", "--prefix=orbicient/", commit + ":orbicient"],
        undefined,
        env,
      );
      yield* gitOk(repo, ["checkout-index", "-a", "--prefix=" + layerDir + "/"], undefined, env);
      return yield* withWorktree(repo, base.t3Parent, (tree) =>
        Effect.gen(function* () {
          const build = yield* buildCandidate(tree, layerDir, {
            regenerateCatalogs: true,
            ...(options.generateCatalogs ? { generateCatalogs: options.generateCatalogs } : {}),
          });
          const found: string[] = [];
          for (const patch of build.patches)
            if (patch.result !== "applied")
              found.push(`patch ${patch.name}: ${patch.result}; the rebuild stopped here`);
            else if (patch.contextMoved)
              found.push(`patch ${patch.name}: context moved; refresh and re-check this patch`);
          const candidate = yield* snapshotTree(tree);
          for (const { status, file } of yield* changedPaths(repo, candidate, commit + "^{tree}"))
            found.push(`${file}: ${DESCRIBE[status]}`);
          return found;
        }),
      );
    }),
  );
  return {
    layered: true,
    t3Parent: base.t3Parent,
    equal: differences.length === 0,
    differences,
  };
});

/**
 * Whether any of `files` is layer data or a path a layer step writes (removed, branded, own file
 * or patched), going by the layer in `repo`'s working tree.
 */
export const touchesLayer = Effect.fn("verifyLayer.touchesLayer")(function* (
  repo: string,
  files: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (files.some((file) => file.startsWith("orbicient/"))) return true;
  const manifest = yield* readLayerManifest(repo);
  const rules = yield* loadBrandRules(path.join(repo, "orbicient/brand.json")).pipe(
    Effect.mapError(
      (error) => new LayerError({ message: "Cannot read the brand rules: " + error }),
    ),
  );
  const branded = [
    ...rules.copyPaths,
    ...rules.copyRules.flatMap((rule) => rule.paths ?? []),
    ...rules.identity.flatMap((rule) => rule.paths),
  ];
  const { seriesFile, names } = yield* readPatchSeries(repo);
  const patched = new Set<string>();
  for (const name of names) {
    const text = yield* fs
      .readFileString(path.join(path.dirname(seriesFile), name))
      .pipe(Effect.orElseSucceed(() => ""));
    for (const match of text.matchAll(/^(?:---|\+\+\+) [ab]\/(.+)$/gm)) patched.add(match[1]!);
  }
  for (const file of files) {
    if (patched.has(file) || matchesAny(file, branded)) return true;
    if (
      manifest.removePaths.some((glob) => file.startsWith(glob + "/") || matchesAny(file, [glob]))
    )
      return true;
    if (yield* fs.exists(path.join(repo, manifest.ownFilesDir, file))) return true;
  }
  return false;
});

const command = Command.make(
  "orbicient-verify",
  {
    commit: Argument.String("commit").pipe(
      Argument.withDescription("The commit to verify. Defaults to HEAD."),
      Argument.optional,
    ),
  },
  ({ commit }) =>
    verifyLayer(Option.getOrElse(commit, () => "HEAD")).pipe(
      Effect.flatMap((result) =>
        Effect.gen(function* () {
          if (!result.layered) {
            yield* Console.log("orbicient:verify skipped: " + result.differences.join("\n"));
            return;
          }
          if (result.equal) {
            yield* Console.log(`orbicient:verify: equal to ${result.t3Parent} + layer.`);
          } else {
            yield* Console.error(
              `orbicient:verify: differs from ${result.t3Parent} + layer:\n  ` +
                result.differences.join("\n  "),
            );
            process.exitCode = 1;
          }
        }),
      ),
      Effect.catch((error) =>
        Console.error("orbicient:verify failed: " + error.message).pipe(
          Effect.andThen(Effect.sync(() => (process.exitCode = 1))),
        ),
      ),
    ),
).pipe(
  Command.withDescription(
    "Check that a commit's tree equals its T3 parent rebuilt with the Orbicient layer.",
  ),
);

if (import.meta.main)
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
