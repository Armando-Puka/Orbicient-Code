import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import { LayerError } from "./layer.ts";

const SECTION = /^([A-Za-z]+):/;
const KEY = (indent: number) => new RegExp(`^ {${indent}}(?! )(.+?):(?: (.*))?$`);
const isLayerError = Schema.is(LayerError);
const unquote = (key: string) => key.replace(/^'(.*)'$/, "$1").replace(/^"(.*)"$/, "$1");

/**
 * Drops the peer groups pnpm appends to a resolved version (`1.0.0(react@19.2.0)`), keeping an
 * applied patch's hash: a removed package takes its optional peers out of the remaining entries,
 * and each peer's own version is still compared through its own entry.
 */
function withoutPeers(resolved: string): string {
  let kept = "";
  let depth = 0;
  let group = "";
  for (const char of resolved) {
    if (char === "(") depth += 1;
    if (depth === 0) kept += char;
    else group += char;
    if (char === ")") {
      depth -= 1;
      if (depth === 0) {
        if (group.startsWith("(patch_hash=")) kept += group;
        group = "";
      }
    }
  }
  return kept;
}

/**
 * The lockfile's entries, each document read on its own: every package and snapshot key, and each
 * importer's resolved version of each dependency.
 */
function lockfileEntries(text: string): Map<string, string> {
  const entries = new Map<string, string>();
  let document = 0;
  let section = "";
  let importer = "";
  let group = "";
  let dependency = "";
  for (const line of text.split("\n")) {
    if (line === "---") {
      document += 1;
      section = "";
      continue;
    }
    const top = SECTION.exec(line);
    if (top) {
      section = top[1]!;
      continue;
    }
    if (section === "packages" || section === "snapshots") {
      const key = KEY(2).exec(line);
      if (key) entries.set(`${document}\0${section} ${withoutPeers(unquote(key[1]!))}`, "");
      continue;
    }
    if (section !== "importers") continue;
    const level2 = KEY(2).exec(line);
    if (level2) {
      importer = unquote(level2[1]!);
      continue;
    }
    const level4 = KEY(4).exec(line);
    if (level4) {
      group = level4[1]!;
      continue;
    }
    const level6 = KEY(6).exec(line);
    if (level6) {
      dependency = unquote(level6[1]!);
      continue;
    }
    const version = /^ {8}version: (.*)$/.exec(line);
    if (version)
      entries.set(
        `${document}\0importers ${importer} ${group} ${dependency}`,
        withoutPeers(version[1]!.trim()),
      );
  }
  return entries;
}

const describeKey = (key: string) => key.slice(key.indexOf("\0") + 1);

/** What `after` added or changed against `before`; a lockfile that only lost entries has none. */
export function lockfileChanges(before: string, after: string): ReadonlyArray<string> {
  const old = lockfileEntries(before);
  const changes: Array<string> = [];
  for (const [key, value] of lockfileEntries(after)) {
    const previous = old.get(key);
    if (previous === undefined) changes.push(`${describeKey(key)}: added`);
    else if (previous !== value) changes.push(`${describeKey(key)}: ${previous} -> ${value}`);
  }
  return changes;
}

export type LockfileInstall = (
  treeDir: string,
) => Effect.Effect<
  void,
  LayerError | PlatformError.PlatformError,
  ChildProcessSpawner.ChildProcessSpawner
>;

/**
 * Rewrites only the lockfile from the tree's package.json files. pnpm's safety settings stay as the
 * repository sets them, its release-age check included; it may fetch missing registry metadata.
 */
export const installLockfileOnly = Effect.fn("lockfile.installLockfileOnly")(function* (
  treeDir: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make("vp", ["i", "--lockfile-only", "--prefer-offline"], {
          cwd: treeDir,
          stdin: "ignore",
        }),
      );
      const [output, exit] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(Stream.merge(handle.stdout, handle.stderr))),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      if (exit !== 0)
        return yield* new LayerError({
          message: `vp i --lockfile-only --prefer-offline failed in ${treeDir}:\n${output.trim()}`,
        });
    }),
  );
});

/**
 * Drops the lockfile entries the layer's removals left without a dependent. Fails when the rewrite
 * would add an entry or change a remaining one: the layer removes packages, never re-resolves them.
 */
export const pruneLockfile = Effect.fn("lockfile.prune")(function* (
  treeDir: string,
  install: LockfileInstall,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(treeDir, "pnpm-lock.yaml");
  if (!(yield* fs.exists(file))) return { pruned: false, removed: 0 };
  const before = yield* fs.readFileString(file);
  yield* install(treeDir).pipe(
    Effect.mapError((error) =>
      isLayerError(error)
        ? error
        : new LayerError({ message: "The lockfile step failed: " + error.message }),
    ),
  );
  const after = yield* fs.readFileString(file);
  const changes = lockfileChanges(before, after);
  if (changes.length > 0)
    return yield* new LayerError({
      message: `The lockfile step changed entries it may only remove:\n${changes.join("\n")}`,
    });
  const kept = lockfileEntries(after);
  const removed = [...lockfileEntries(before).keys()].filter((key) => !kept.has(key)).length;
  return { pruned: true, removed };
});
