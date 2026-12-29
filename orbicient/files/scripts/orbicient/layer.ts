import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

export const LayerManifest = Schema.Struct({
  removePaths: Schema.Array(Schema.String),
  /**
   * All an agent repair may change without the owner: these patches (names or globs) and own files
   * (globs under `ownFilesDir`). A repair touching anything else waits for the owner.
   */
  repairable: Schema.Struct({
    patches: Schema.Array(Schema.String),
    files: Schema.Array(Schema.String),
  }),
  ownFilesDir: Schema.Literal("orbicient/files"),
  patchSeries: Schema.Literal("orbicient/patches/series"),
});
export type LayerManifest = typeof LayerManifest.Type;
const decodeManifest = Schema.decodeEffect(Schema.fromJsonString(LayerManifest));

export type PatchResult = {
  name: string;
  result: "applied" | "conflict" | "missing-context";
  /** Applied only through the 3-way fallback: its recorded context no longer matches the tree. */
  contextMoved?: true;
  /** The index tree before and after this patch, when asked for with `recordTrees`. */
  trees?: { before: string; after: string };
};
export type ApplyReport = {
  removed: string[];
  /** `removePaths` entries that matched nothing in the tree. */
  unmatched: string[];
  copied: string[];
  patches: PatchResult[];
};

export class LayerError extends Schema.TaggedError<LayerError>()("LayerError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

const fail = (message: string) => Effect.fail(new LayerError({ message }));

export const git = Effect.fn("layer.git")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
  input?: string,
  env?: Record<string, string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make("git", args, {
          cwd,
          stdin: input === undefined ? "ignore" : Stream.make(new TextEncoder().encode(input)),
          ...(env ? { env, extendEnv: true } : {}),
        }),
      );
      const [stdout, stderr, exit] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(handle.stdout)),
          Stream.mkString(Stream.decodeText(handle.stderr)),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return { stdout, stderr: stderr.trim(), exit };
    }),
  ).pipe(Effect.catch((error) => fail("git " + args[0] + " could not run: " + String(error))));
});

export const gitOk = Effect.fn("layer.gitOk")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
  input?: string,
  env?: Record<string, string>,
) {
  const result = yield* git(cwd, args, input, env);
  if (result.exit !== 0) return yield* fail("git " + args[0] + " failed: " + result.stderr);
  return result.stdout;
});

const nulList = (paths: ReadonlyArray<string>) => paths.map((p) => p + "\0").join("");

export const readLayerManifest = Effect.fn("layer.readManifest")(function* (layerDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(layerDir, "orbicient/layer.json");
  const text = yield* fs
    .readFileString(file)
    .pipe(Effect.catch(() => fail("Cannot read the layer manifest at " + file)));
  return yield* decodeManifest(text).pipe(
    Effect.catch((error) => fail("Invalid layer manifest at " + file + ": " + String(error))),
  );
});

/**
 * Removes the tree's files matching `removePaths`, staged through the index so `git apply --3way`
 * later sees an index that matches the tree. `unmatched` lists each entry that matched nothing.
 */
export const removeLayerPaths = Effect.fn("layer.removePaths")(function* (
  treeDir: string,
  layerDir: string,
) {
  const { removePaths } = yield* readLayerManifest(layerDir);
  if (removePaths.length === 0) return { removed: [], unmatched: [] };
  const specs = removePaths.map((glob) => ":(glob)" + glob);
  const listed = yield* git(
    treeDir,
    ["ls-files", "-z", "--error-unmatch", "--", ...specs],
    undefined,
    {
      LC_ALL: "C",
    },
  );
  const unmatched = removePaths.filter((_, index) =>
    listed.stderr.includes(`pathspec '${specs[index]}' did not match`),
  );
  if (listed.exit !== 0 && unmatched.length === 0)
    return yield* fail("git ls-files failed: " + listed.stderr);
  const removed = [...new Set(listed.stdout.split("\0").filter(Boolean))].sort();
  if (removed.length > 0)
    yield* gitOk(
      treeDir,
      ["rm", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"],
      nulList(removed.map((file) => ":(literal)" + file)),
    );
  return { removed, unmatched };
});

export const copyOwnFiles = Effect.fn("layer.copyOwnFiles")(function* (
  treeDir: string,
  layerDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { ownFilesDir } = yield* readLayerManifest(layerDir);
  const source = path.join(layerDir, ownFilesDir);
  const copied = yield* Effect.gen(function* () {
    const entries = yield* fs.readDirectory(source, { recursive: true });
    const files: string[] = [];
    for (const entry of entries) {
      // `.keep` only holds the empty folder in Git; it is not an owned file.
      if (path.basename(entry) === ".keep") continue;
      if ((yield* fs.stat(path.join(source, entry))).type !== "File") continue;
      files.push(entry.split(path.sep).join("/"));
    }
    files.sort();
    for (const file of files) {
      const target = path.join(treeDir, file);
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.copyFile(path.join(source, file), target);
    }
    return files;
  }).pipe(
    Effect.catch((error) => fail("Cannot copy own files from " + source + ": " + String(error))),
  );
  if (copied.length > 0)
    yield* gitOk(
      treeDir,
      ["add", "-f", "--pathspec-from-file=-", "--pathspec-file-nul"],
      nulList(copied.map((file) => ":(literal)" + file)),
    );
  return copied;
});

export const readPatchSeries = Effect.fn("layer.readPatchSeries")(function* (layerDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { patchSeries } = yield* readLayerManifest(layerDir);
  const seriesFile = path.join(layerDir, patchSeries);
  const series = yield* fs
    .readFileString(seriesFile)
    .pipe(Effect.catch(() => fail("Cannot read the patch series at " + seriesFile)));
  const names = series
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  return { seriesFile, names };
});

export const applyPatchSeries = Effect.fn("layer.applyPatchSeries")(function* (
  treeDir: string,
  layerDir: string,
  options: { recordTrees?: boolean } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { seriesFile, names } = yield* readPatchSeries(layerDir);
  // `git apply --3way` refuses files whose working copy differs from the index, as after branding.
  if (names.length > 0) yield* gitOk(treeDir, ["add", "-u"]);
  const patches: PatchResult[] = [];
  const indexTree = () => gitOk(treeDir, ["write-tree"]).pipe(Effect.map((out) => out.trim()));
  for (const name of names) {
    const file = path.join(path.dirname(seriesFile), name);
    if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false))))
      return yield* fail("Patch " + name + " is listed in the series but missing");
    const before = options.recordTrees ? yield* indexTree() : undefined;
    const exact = yield* git(treeDir, ["apply", "--check", "--whitespace=nowarn", file]);
    const applied = yield* git(treeDir, ["apply", "--3way", "--whitespace=nowarn", file]);
    if (applied.exit === 0) {
      patches.push({
        name,
        result: "applied",
        ...(exact.exit === 0 ? {} : { contextMoved: true as const }),
        ...(before === undefined ? {} : { trees: { before, after: yield* indexTree() } }),
      });
      continue;
    }
    const unmerged = yield* gitOk(treeDir, ["ls-files", "-u", "-z"]);
    patches.push({ name, result: unmerged ? "conflict" : "missing-context" });
    break;
  }
  return patches;
});

export const applyLayer = Effect.fn("layer.apply")(function* (treeDir: string, layerDir: string) {
  const { removed, unmatched } = yield* removeLayerPaths(treeDir, layerDir);
  const copied = yield* copyOwnFiles(treeDir, layerDir);
  const patches = yield* applyPatchSeries(treeDir, layerDir);
  const report: ApplyReport = { removed, unmatched, copied, patches };
  return report;
});
