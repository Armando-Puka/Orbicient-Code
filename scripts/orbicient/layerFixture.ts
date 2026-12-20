import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { syncTrailer } from "./candidate.ts";
import { gitOk } from "./layer.ts";

type Files = Record<string, string>;
type LayerInput = {
  removePaths?: string[];
  repairable?: { patches: string[]; files: string[] };
  files?: Files;
  series?: string[];
  patches?: Files;
};

const FIXTURE_GIT = [
  "-c",
  "user.name=Fixture",
  "-c",
  "user.email=fixture@example.invalid",
  "-c",
  "commit.gpgSign=false",
  "-c",
  "core.hooksPath=/dev/null",
];

// Swaps only "T3 Code" under src/, so a fixture shows branding runs inside the candidate build.
const BRAND = {
  copyPaths: ["src/**"],
  copyRules: [{ pattern: "T3 Code", replacement: "Orbicient Code" }],
  identity: [],
  exceptions: { paths: [".git/**"], patterns: [] },
};

export const CATALOG_DIR = "apps/web/src/i18n/translations/";

/** Stands in for the real catalog generator: writes en.json from the t("…") calls in app.tsx. */
export const generateCatalogsStandIn = Effect.fn("layerFixture.generateCatalogs")(function* (
  treeDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const source = path.join(treeDir, "apps/web/src/app.tsx");
  if (!(yield* fs.exists(source))) return [];
  const keys = [...(yield* fs.readFileString(source)).matchAll(/t\("([^"]+)"\)/g)]
    .map((match) => match[1]!)
    .sort();
  const entries = keys.map((key) => `  "${key}": "${key}"`).join(",\n");
  yield* fs.writeFileString(path.join(treeDir, CATALOG_DIR, "en.json"), `{\n${entries}\n}\n`);
  return [];
});

/** Builds repositories shaped like a sync: a T3 history, a previous Orbicient commit, and a commit with both as parents. */
export const layerFixture = Effect.fn("layerFixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-layer-test-" });
  const git = (cwd: string, ...args: string[]) =>
    gitOk(cwd, [...FIXTURE_GIT, ...args]).pipe(Effect.map((out) => out.trim()));
  const write = Effect.fn("layerFixture.write")(function* (
    dir: string,
    file: string,
    body: string,
  ) {
    const target = path.join(dir, file);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFileString(target, body);
  });
  const read = (dir: string, file: string) => fs.readFileString(path.join(dir, file));
  const exists = (dir: string, file: string) => fs.exists(path.join(dir, file));
  const replaceFiles = Effect.fn("layerFixture.replaceFiles")(function* (
    dir: string,
    files: Files,
  ) {
    yield* git(dir, "rm", "-rqf", "--ignore-unmatch", ".");
    for (const [file, body] of Object.entries(files)) yield* write(dir, file, body);
    yield* git(dir, "add", "-A");
  });

  let scratchCount = 0;
  /** A patch in `git diff` form from each file's before to after text. */
  const patch = Effect.fn("layerFixture.patch")(function* (
    changes: Record<string, [string, string]>,
  ) {
    const dir = path.join(root, "scratch-" + scratchCount++);
    yield* fs.makeDirectory(dir);
    yield* git(dir, "init", "-q", "-b", "main");
    for (const [file, [before]] of Object.entries(changes)) yield* write(dir, file, before);
    yield* git(dir, "add", "-A");
    yield* git(dir, "commit", "-q", "-m", "before");
    for (const [file, [, after]] of Object.entries(changes)) yield* write(dir, file, after);
    return yield* gitOk(dir, ["diff"]);
  });

  const layerFiles = (layer: LayerInput): Files => {
    const files: Files = {
      "orbicient/layer.json": JSON.stringify({
        removePaths: layer.removePaths ?? [],
        repairable: layer.repairable ?? { patches: [], files: [] },
        ownFilesDir: "orbicient/files",
        patchSeries: "orbicient/patches/series",
      }),
      "orbicient/brand.json": JSON.stringify(BRAND),
      "orbicient/files/.keep": "",
      "orbicient/patches/series": (layer.series ?? []).map((name) => name + "\n").join(""),
    };
    for (const [file, body] of Object.entries(layer.files ?? {}))
      files["orbicient/files/" + file] = body;
    for (const [file, body] of Object.entries(layer.patches ?? {}))
      files["orbicient/patches/" + file] = body;
    return files;
  };

  /**
   * `upstream` lists the T3 commits oldest first; the last is the T3 parent. `tree` is what the
   * layered commit holds outside orbicient/. The checkout ends on the layered commit.
   */
  const repo = Effect.fn("layerFixture.repo")(function* (input: {
    upstream: Files[];
    layer: LayerInput;
    tree: Files;
    /** The commit the sync trailer names; defaults to the T3 parent. */
    trailer?: (commits: { t3: string; previous: string }) => string;
  }) {
    const dir = path.join(root, "repo");
    yield* fs.makeDirectory(dir);
    yield* git(dir, "init", "-q", "-b", "t3");
    // Verify and refresh link the checkout's installed dependencies into their temporary worktree.
    yield* write(dir, "node_modules/.keep", "");
    // Stands in for the installed formatter: fixture files are left as written.
    yield* write(dir, "node_modules/.bin/vp", "#!/bin/sh\nexit 0\n");
    yield* fs.chmod(path.join(dir, "node_modules/.bin/vp"), 0o755);
    yield* write(dir, ".git/info/exclude", "node_modules\n");
    for (const files of input.upstream) {
      yield* replaceFiles(dir, files);
      yield* git(dir, "commit", "-q", "--allow-empty", "-m", "t3");
    }
    const t3 = yield* git(dir, "rev-parse", "HEAD");
    yield* git(dir, "checkout", "-q", "--orphan", "main");
    yield* replaceFiles(dir, { "README.md": "previous Orbicient commit\n" });
    yield* git(dir, "commit", "-q", "-m", "previous");
    const previous = yield* git(dir, "rev-parse", "HEAD");
    yield* replaceFiles(dir, { ...input.tree, ...layerFiles(input.layer) });
    const tree = yield* git(dir, "write-tree");
    const trailer = syncTrailer(input.trailer?.({ t3, previous }) ?? t3);
    const parents = ["-p", previous, "-p", t3];
    const layered = yield* git(dir, "commit-tree", tree, ...parents, "-m", "sync", "-m", trailer);
    yield* git(dir, "reset", "-q", "--hard", layered);
    return { dir, t3, layered };
  });

  /**
   * Upstream app.ts carries the product name, so its patches are written in branded text. Two
   * patches touch app.ts (0002 last), 0001 also touches b.ts, guard.ts is an own file, old.ts is
   * removed and other.ts is nobody's.
   */
  const sample = Effect.fn("layerFixture.sample")(function* (treeEdits: Files = {}) {
    const app = {
      upstream: "// T3 Code\none\ntwo\nthree\n",
      branded: "// Orbicient Code\none\ntwo\nthree\n",
      first: "// Orbicient Code\none\ntwo\ntwo and a half\nthree\n",
      second: "// Orbicient Code\none\ntwo\ntwo and a half\nTHREE\n",
    };
    return yield* repo({
      upstream: [
        {
          "src/app.ts": app.upstream,
          "src/b.ts": "b1\nb2\nb3\n",
          "src/old.ts": "old\n",
          "src/other.ts": "other\n",
        },
      ],
      layer: {
        removePaths: ["src/old.ts"],
        repairable: {
          patches: ["0001-first.patch", "0002-second.patch", "0302-*"],
          files: ["src/guard.ts"],
        },
        files: { "src/guard.ts": "guard\n" },
        series: ["0001-first.patch", "0002-second.patch"],
        patches: {
          "0001-first.patch": yield* patch({
            "src/app.ts": [app.branded, app.first],
            "src/b.ts": ["b1\nb2\nb3\n", "b1\nB2\nb3\n"],
          }),
          "0002-second.patch": yield* patch({ "src/app.ts": [app.first, app.second] }),
        },
      },
      tree: {
        "src/app.ts": app.second,
        "src/b.ts": "b1\nB2\nb3\n",
        "src/guard.ts": "guard\n",
        "src/other.ts": "other\n",
        ...treeEdits,
      },
    });
  });

  /** The T3 parent moved a context line of the patch's only hunk; a 3-way merge still applies it cleanly. */
  const movedContext = Effect.fn("layerFixture.movedContext")(function* () {
    return yield* repo({
      upstream: [
        { "src/m.ts": "1\n2\n3\n4\n5\n6\n7\n" },
        { "src/m.ts": "1\nTWO\n3\n4\n5\n6\n7\n" },
      ],
      layer: {
        series: ["m.patch"],
        patches: {
          "m.patch": yield* patch({
            "src/m.ts": ["1\n2\n3\n4\n5\n6\n7\n", "1\n2\n3\nFOUR\n5\n6\n7\n"],
          }),
        },
      },
      tree: { "src/m.ts": "1\nTWO\n3\nFOUR\n5\n6\n7\n" },
    });
  });

  /**
   * A web app whose English catalog the generator stand-in derives from app.tsx. The patch adds a
   * message and its French value, so the committed en.json holds only after regeneration.
   */
  const catalogs = Effect.fn("layerFixture.catalogs")(function* () {
    const app = {
      upstream: 't("Hello")\n',
      patched: 't("Hello")\nt("Bye")\n',
    };
    const fr = {
      upstream: '{\n  "Hello": "Bonjour"\n}\n',
      patched: '{\n  "Bye": "Au revoir",\n  "Hello": "Bonjour"\n}\n',
    };
    return yield* repo({
      upstream: [
        {
          "apps/web/src/app.tsx": app.upstream,
          [CATALOG_DIR + "en.json"]: '{\n  "Hello": "Hello"\n}\n',
          [CATALOG_DIR + "fr.json"]: fr.upstream,
        },
      ],
      layer: {
        series: ["0001-bye.patch"],
        patches: {
          "0001-bye.patch": yield* patch({
            "apps/web/src/app.tsx": [app.upstream, app.patched],
            [CATALOG_DIR + "fr.json"]: [fr.upstream, fr.patched],
          }),
        },
      },
      tree: {
        "apps/web/src/app.tsx": app.patched,
        [CATALOG_DIR + "en.json"]: '{\n  "Bye": "Bye",\n  "Hello": "Hello"\n}\n',
        [CATALOG_DIR + "fr.json"]: fr.patched,
      },
    });
  });

  const worktrees = (dir: string) =>
    git(dir, "worktree", "list", "--porcelain").pipe(
      Effect.map((out) => out.split("\n").filter((line) => line.startsWith("worktree ")).length),
    );

  return {
    root,
    git,
    write,
    read,
    exists,
    patch,
    repo,
    sample,
    movedContext,
    catalogs,
    worktrees,
  };
});
