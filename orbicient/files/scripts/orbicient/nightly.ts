#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
// plist is CommonJS; Node cannot load its named exports from an ES module.
import Plist from "plist";
import { repoRoot } from "./candidate.ts";
import { LayerError, git, gitOk } from "./layer.ts";

export const NIGHTLY_APP_NAME = "Orbicient Code (Nightly).app";
const BUILD_PREFIX = "Orbicient-Nightly-";
const KEEP = 3;

export const NightlyLabel = Schema.Literals(["quick-checked", "fully tested"]);
export type NightlyLabel = typeof NightlyLabel.Type;

/** Written next to each finished build; a folder without it is not a Nightly build. */
export const NightlyRecord = Schema.Struct({
  version: Schema.String,
  commit: Schema.String,
  label: NightlyLabel,
  app: Schema.String,
  builtAt: Schema.optional(Schema.String),
});
export type NightlyRecord = typeof NightlyRecord.Type;
const decodeRecord = Schema.decodeEffect(Schema.fromJsonString(NightlyRecord));
const isLayerError = Schema.is(LayerError);
const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(NightlyRecord));
const ServerManifest = Schema.fromJsonString(Schema.Struct({ version: Schema.String }));

/** Builds the desktop app of `treeDir` with `version` into `outputDir`. */
export type NightlyBuilder = (input: {
  treeDir: string;
  version: string;
  outputDir: string;
}) => Effect.Effect<void, LayerError, ChildProcessSpawner.ChildProcessSpawner>;

const fail = (message: string) => Effect.fail(new LayerError({ message }));

export const upgradesRoot = Effect.fn("nightly.upgradesRoot")(function* () {
  const path = yield* Path.Path;
  const home = yield* Config.String("HOME");
  return path.join(home, "Library/Application Support/Orbicient Upgrades");
});

/** Where the owner's Nightly runs today. */
export const defaultInstallTarget = Effect.fn("nightly.defaultInstallTarget")(function* () {
  const path = yield* Path.Path;
  const home = yield* Config.String("HOME");
  return path.join(home, "Projects/Orbicient-Code/release-nightly/app", NIGHTLY_APP_NAME);
});

/** `<YYYYMMDD>.<n>` of a Nightly version, as numbers for ordering. */
const stampOf = (version: string) => {
  const match = /-nightly\.(\d{8})\.(\d+)$/.exec(version);
  return match ? { date: match[1]!, n: Number(match[2]) } : undefined;
};

export const olderNightlyBuild = (record: NightlyRecord, folder: string, installed: string) => {
  const stamp = stampOf(record.version);
  const current = stampOf(installed);
  return (
    !!stamp &&
    !!current &&
    record.app === NIGHTLY_APP_NAME &&
    folder === `${BUILD_PREFIX}${stamp.date}.${stamp.n}` &&
    newestFirst(record, { version: installed }) > 0
  );
};

const newestFirst = (a: { version: string }, b: { version: string }) => {
  const x = stampOf(a.version)!;
  const y = stampOf(b.version)!;
  return x.date === y.date ? y.n - x.n : y.date.localeCompare(x.date);
};

/** The owner's local calendar day of `millis`, as YYYYMMDD. */
const localDate = (millis: number) => {
  const parts = DateTime.toParts(
    DateTime.setZone(DateTime.makeUnsafe(millis), DateTime.zoneMakeLocal()),
  );
  return `${parts.year}${String(parts.month).padStart(2, "0")}${String(parts.day).padStart(2, "0")}`;
};

/** The finished Nightly builds under `buildsDir`, newest first. Other folders are ignored. */
export const listNightlies = Effect.fn("nightly.list")(function* (buildsDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(buildsDir))) return [];
  const builds: Array<NightlyRecord & { dir: string }> = [];
  for (const entry of yield* fs.readDirectory(buildsDir)) {
    if (!entry.startsWith(BUILD_PREFIX)) continue;
    const dir = path.join(buildsDir, entry);
    const record = yield* fs.readFileString(path.join(dir, "nightly.json")).pipe(
      Effect.flatMap(decodeRecord),
      Effect.orElseSucceed(() => undefined),
    );
    if (record && stampOf(record.version)) builds.push({ ...record, dir });
  }
  return builds.sort(newestFirst);
});

/** The version of the app bundle at `appPath`, if one is there. */
export const appVersion = Effect.fn("nightly.appVersion")(function* (appPath: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs
    .readFileString(path.join(appPath, "Contents/Info.plist"))
    .pipe(Effect.orElseSucceed(() => undefined));
  if (text === undefined) return undefined;
  const info = yield* Effect.try({ try: () => Plist.parse(text), catch: () => undefined }).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  const version =
    info && typeof info === "object" && !Array.isArray(info)
      ? (info as Record<string, unknown>)["CFBundleShortVersionString"]
      : undefined;
  return typeof version === "string" ? version : undefined;
});

/** Keeps the newest `keep` builds and the one installed at `installedApp`; removes the rest. */
export const pruneNightlies = Effect.fn("nightly.prune")(function* (
  buildsDir: string,
  options: { keep?: number; installedApp: string },
) {
  const fs = yield* FileSystem.FileSystem;
  const installed = yield* appVersion(options.installedApp);
  const builds = yield* listNightlies(buildsDir);
  const removed: string[] = [];
  for (const [index, build] of builds.entries()) {
    if (index < (options.keep ?? KEEP) || build.version === installed) continue;
    yield* fs.remove(build.dir, { recursive: true });
    removed.push(build.dir);
  }
  return removed;
});

/** Finds the one app bundle the builder left under `dir`. */
const findApp = Effect.fn("nightly.findApp")(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const found: string[] = [];
  const pending = [{ dir, depth: 2 }];
  for (let next = pending.pop(); next; next = pending.pop()) {
    for (const entry of yield* fs.readDirectory(next.dir)) {
      const full = path.join(next.dir, entry);
      if (entry === NIGHTLY_APP_NAME) found.push(full);
      else if (next.depth > 0 && (yield* fs.stat(full)).type === "Directory")
        pending.push({ dir: full, depth: next.depth - 1 });
    }
  }
  if (found.length !== 1)
    return yield* fail(`The build left ${found.length} copies of ${NIGHTLY_APP_NAME} in ${dir}`);
  return found[0]!;
});

/** A detached worktree of `commit` in a temporary folder, removed afterwards; nothing is linked in. */
const withCleanWorktree = <A, E, R>(
  repo: string,
  commit: string,
  use: (dir: string) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-nightly-" });
      yield* Effect.acquireRelease(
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

// Values a developer shell may carry that would point the build at a dev server or another data folder.
const SCRUBBED_ENV = [
  "ORBICIENT_HOME",
  "ORBICIENT_PORT",
  "VITE_HTTP_URL",
  "VITE_WS_URL",
  "VITE_DEV_SERVER_URL",
  "ELECTRON_RUN_AS_NODE",
  "NODE_OPTIONS",
];

const runInherited = Effect.fn("nightly.run")(function* (
  cwd: string,
  command: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !SCRUBBED_ENV.includes(key)),
  );
  const exit = yield* Effect.scoped(
    spawner
      .spawn(
        ChildProcess.make(command, args, {
          cwd,
          env,
          extendEnv: false,
          stdin: "ignore",
          stdout: "inherit",
          stderr: "inherit",
        }),
      )
      .pipe(Effect.flatMap((handle) => handle.exitCode)),
  ).pipe(
    Effect.mapError(
      (error) => new LayerError({ message: `${command} could not run: ${String(error)}` }),
    ),
  );
  if (Number(exit) !== 0)
    return yield* fail(`${command} ${args.join(" ")} failed with exit code ${Number(exit)}`);
});

/** The repository's desktop artifact command, run in the clean worktree with its own install. */
export const desktopArtifactBuilder: NightlyBuilder = ({ treeDir, version, outputDir }) =>
  runInherited(treeDir, "vp", ["install", "--frozen-lockfile"]).pipe(
    Effect.andThen(
      runInherited(treeDir, "vp", [
        "run",
        "dist:desktop:artifact",
        "--platform",
        "mac",
        "--arch",
        "arm64",
        "--target",
        "dir",
        "--build-version",
        version,
        "--output-dir",
        outputDir,
      ]),
    ),
  );

/**
 * Builds the Nightly app of `commit` from a clean worktree into the upgrades folder, records its
 * label next to it, and keeps the newest three builds plus the one installed.
 * Never installs, quits or restarts anything.
 */
export const buildNightly = Effect.fn("nightly.build")(function* (
  commit: string,
  label: NightlyLabel,
  options: {
    repo?: string;
    buildsDir?: string;
    builder?: NightlyBuilder;
    installedApp?: string;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repo = options.repo ?? (yield* repoRoot());
  const buildsDir = options.buildsDir ?? (yield* upgradesRoot());
  const installedApp = options.installedApp ?? (yield* defaultInstallTarget());
  const builder = options.builder ?? desktopArtifactBuilder;
  const fullCommit = (yield* gitOk(repo, ["rev-parse", "--verify", `${commit}^{commit}`])).trim();

  const startedAt = yield* Clock.currentTimeMillis;
  const date = localDate(startedAt);
  // Folders count whether or not they hold a record, so a half-made leftover never blocks a build.
  const folderPattern = new RegExp(`^${BUILD_PREFIX}${date}\\.(\\d+)$`);
  const sameDay = [
    ...(yield* listNightlies(buildsDir))
      .map((build) => stampOf(build.version)!)
      .filter((stamp) => stamp.date === date)
      .map((stamp) => stamp.n),
    ...((yield* fs.exists(buildsDir)) ? yield* fs.readDirectory(buildsDir) : [])
      .map((entry) => folderPattern.exec(entry))
      .filter((match) => match !== null)
      .map((match) => Number(match[1])),
  ];
  const n = Math.max(0, ...sameDay) + 1;
  const buildDir = path.join(buildsDir, `${BUILD_PREFIX}${date}.${n}`);
  if (yield* fs.exists(buildDir))
    return yield* fail(`${buildDir} already exists; remove it or let the next build number it`);

  const { appPath, version } = yield* withCleanWorktree(repo, fullCommit, (treeDir) =>
    Effect.gen(function* () {
      const manifest = yield* fs
        .readFileString(path.join(treeDir, "apps/server/package.json"))
        .pipe(Effect.flatMap(Schema.decodeEffect(ServerManifest)));
      const base = manifest.version.replace(/[-+].*$/, "");
      const version = `${base}-nightly.${date}.${n}`;
      const outputDir = path.join(buildDir, "out");
      yield* fs.makeDirectory(outputDir, { recursive: true });
      yield* builder({ treeDir, version, outputDir });
      const appPath = path.join(buildDir, "app", NIGHTLY_APP_NAME);
      yield* fs.makeDirectory(path.dirname(appPath), { recursive: true });
      yield* fs.rename(yield* findApp(outputDir), appPath);
      yield* fs.remove(outputDir, { recursive: true });
      const built = yield* appVersion(appPath);
      if (built !== version)
        return yield* fail(`The built app reports version ${built ?? "none"}, expected ${version}`);
      const record = yield* encodeRecord({
        version,
        commit: fullCommit,
        label,
        app: NIGHTLY_APP_NAME,
        builtAt: DateTime.formatIso(DateTime.makeUnsafe(startedAt)),
      });
      yield* fs.writeFileString(path.join(buildDir, "nightly.json"), record + "\n");
      return { appPath, version };
    }),
  ).pipe(
    Effect.mapError((error) =>
      isLayerError(error) ? error : new LayerError({ message: error.message }),
    ),
    Effect.tapError(() =>
      fs.remove(buildDir, { recursive: true, force: true }).pipe(Effect.ignore),
    ),
  );

  const pruned = yield* pruneNightlies(buildsDir, { installedApp });
  return { appPath, version, label, commit: fullCommit, buildDir, pruned };
});

const LABEL_FLAG = { "quick-checked": "quick-checked", "fully-tested": "fully tested" } as const;

const command = Command.make(
  "orbicient-nightly",
  {
    commit: Argument.String("commit").pipe(
      Argument.withDescription("The Orbicient commit to build, normally the sync just made."),
    ),
    label: Flag.Literals("label", ["quick-checked", "fully-tested"] as const).pipe(
      Flag.withDescription("What the commit passed: the quick checks or the full test run."),
    ),
  },
  ({ commit, label }) =>
    buildNightly(commit, LABEL_FLAG[label]).pipe(
      Effect.flatMap((build) =>
        Console.log(
          [
            `Built Orbicient Code ${build.version} (${build.label}) from ${build.commit}`,
            `  ${build.appPath}`,
            ...build.pruned.map((dir) => `Removed old build ${dir}`),
            "Install it when ready: vp run orbicient:install-nightly",
          ].join("\n"),
        ),
      ),
      Effect.catch((error) =>
        Console.error("orbicient:nightly failed: " + error.message).pipe(
          Effect.andThen(Effect.sync(() => (process.exitCode = 1))),
        ),
      ),
    ),
).pipe(
  Command.withDescription(
    "Build a labelled Nightly app of an Orbicient commit into the upgrades folder, keeping the last three. Never installs it.",
  ),
);

if (import.meta.main)
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
