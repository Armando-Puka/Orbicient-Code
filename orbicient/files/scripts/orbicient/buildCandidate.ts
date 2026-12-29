#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import { regenerateCatalogs } from "./brand.ts";
import { buildCandidate, repoRoot } from "./candidate.ts";
import { LayerError } from "./layer.ts";

/** Builds the layer of the current checkout into `treeDir`, a worktree of a T3 commit. */
export const buildCandidateInto = Effect.fn("buildCandidate.into")(function* (
  treeDir: string,
  regenerate: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tree = path.resolve(treeDir);
  if (!(yield* fs.exists(path.join(tree, ".git"))))
    return yield* new LayerError({
      message: `${tree} is not a worktree; make one with git worktree add --detach <dir> <t3-commit>`,
    });
  if (!(yield* fs.exists(path.join(tree, "node_modules"))))
    return yield* new LayerError({
      message: `${tree} has no installed dependencies, which formatting and catalog regeneration need; run vp i there first`,
    });
  return yield* buildCandidate(tree, yield* repoRoot(), { regenerateCatalogs: regenerate });
});

const catalogsOnly = Effect.fn("buildCandidate.catalogsOnly")(function* (treeDir: string) {
  const path = yield* Path.Path;
  const apps = yield* regenerateCatalogs(path.resolve(treeDir), yield* repoRoot()).pipe(
    Effect.mapError(
      (error) => new LayerError({ message: typeof error === "string" ? error : error.message }),
    ),
  );
  yield* Console.log(
    `catalogs: ${apps.map((app) => `${app.app} re-keyed ${app.rekeyed}`).join(", ")}`,
  );
});

const report = (treeDir: string, regenerate: boolean) =>
  buildCandidateInto(treeDir, regenerate).pipe(
    Effect.flatMap((build) =>
      Effect.gen(function* () {
        yield* Console.log(
          [
            `removed: ${build.removed.length}`,
            `branded: ${build.branded.changed.length} files`,
            `unused identity swaps: ${build.branded.unusedIdentity.length}`,
            ...build.branded.unusedIdentity.map(
              (swap) => `  ${swap.from} (${swap.paths.join(", ")})`,
            ),
            `own files: ${build.copied.length}`,
            ...build.patches.map(
              (patch) =>
                `patch ${patch.name}: ${patch.result}${patch.contextMoved ? " (context moved)" : ""}`,
            ),
            `lockfile: ${build.lockfile.pruned ? `pruned, ${build.lockfile.removed} entries removed` : "no lockfile"}`,
            `catalogs: ${build.catalogs.map((app) => `${app.app} re-keyed ${app.rekeyed}`).join(", ") || "not regenerated"}`,
          ].join("\n"),
        );
        if (build.patches.some((patch) => patch.result !== "applied")) process.exitCode = 1;
      }),
    ),
  );

const command = Command.make(
  "orbicient-candidate",
  {
    treeDir: Argument.String("treeDir").pipe(
      Argument.withDescription("An existing worktree checked out at the T3 commit to build on."),
    ),
    regenerate: Flag.Boolean("regenerate").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Regenerate the translation catalogs (needs dependencies installed)."),
    ),
    catalogsOnly: Flag.Boolean("catalogs-only").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Only regenerate the catalogs of a tree already built, after vp i there.",
      ),
    ),
  },
  ({ treeDir, regenerate, catalogsOnly: onlyCatalogs }) =>
    (onlyCatalogs ? catalogsOnly(treeDir) : report(treeDir, regenerate)).pipe(
      Effect.catch((error) =>
        Console.error("orbicient:candidate failed: " + error.message).pipe(
          Effect.andThen(Effect.sync(() => (process.exitCode = 1))),
        ),
      ),
    ),
).pipe(
  Command.withDescription(
    "Build the Orbicient layer of this checkout into a worktree of a T3 commit: removals, branding, formatting, own files, patches and, with --regenerate, catalogs.",
  ),
);

if (import.meta.main)
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
