#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { regenerateCatalogs } from "./brand.ts";
import {
  type CatalogGenerator,
  buildCandidate,
  extractLayer,
  layeredBase,
  repoRoot,
  snapshotTree,
  syncTrailer,
  withWorktree,
} from "./candidate.ts";
import { LayerError, type PatchResult, gitOk, readPatchSeries } from "./layer.ts";

export type Hold =
  | "privacy-repair"
  | "new-address"
  | "new-library"
  | "tests-beyond-baseline"
  | "patch-unrepaired";

export type SyncResult = {
  status: "shipped" | "held" | "failed";
  t3Commit: string;
  orbicientCommit?: string;
  label?: "quick-checked" | "fully tested";
  holds: Hold[];
  reportPath: string;
};

export type CommandResult = { ok: boolean; output: string };
export type CheckResult = CommandResult & { name: string };
export type HoldReason = { hold: Hold; reason: string };

/** Runs `command` in `dir`. The default spawns it; tests pass a stand-in. */
export type Exec = (
  dir: string,
  command: ReadonlyArray<string>,
  env?: Record<string, string>,
) => Effect.Effect<
  CommandResult,
  never,
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem
>;

export type SyncOptions = {
  mode: "quick" | "full";
  /** The checkout the sync fetches into and commits from; defaults to this script's repository. */
  repo?: string;
  originRemote?: string;
  branch?: string;
  upstreamRemote?: string;
  upstreamBranch?: string;
  /** Where the run's markdown report goes; defaults to the journal's sync-reports folder. */
  reportDir?: string;
  /** Where T3 baselines are cached; defaults to .orbicient-dev/sync in `repo`. */
  stateDir?: string;
  exec?: Exec;
  generateCatalogs?: CatalogGenerator;
};

export const execCommand: Exec = (dir, command, env) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const [name = "", ...args] = command;
      const handle = yield* spawner.spawn(
        ChildProcess.make(name, args, {
          cwd: dir,
          ...(env ? { env, extendEnv: true } : {}),
          forceKillAfter: "5 seconds",
        }),
      );
      const [output, exit] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(handle.all)), handle.exitCode],
        { concurrency: 2 },
      );
      return { ok: exit === 0, output };
    }),
  ).pipe(Effect.catch((error) => Effect.succeed({ ok: false, output: String(error) })));

export type SyncSources = {
  previous: string;
  t3Commit: string;
  /** The T3 commit the previous sync was built on, when there is one. */
  previousT3: string | undefined;
};

/** Fetches Orbicient's branch and T3's, and resolves the commits the sync builds from. */
export const fetchSources = Effect.fn("sync.fetchSources")(function* (
  repo: string,
  remotes: { originRemote: string; branch: string; upstreamRemote: string; upstreamBranch: string },
) {
  yield* gitOk(repo, ["fetch", "-q", "--no-tags", remotes.originRemote, remotes.branch]);
  yield* gitOk(repo, ["fetch", "-q", "--no-tags", remotes.upstreamRemote, remotes.upstreamBranch]);
  const resolve = (ref: string) =>
    gitOk(repo, ["rev-parse", "--verify", ref + "^{commit}"]).pipe(Effect.map((out) => out.trim()));
  const previous = yield* resolve(`refs/remotes/${remotes.originRemote}/${remotes.branch}`);
  const t3Commit = yield* resolve(
    `refs/remotes/${remotes.upstreamRemote}/${remotes.upstreamBranch}`,
  );
  const base = yield* layeredBase(repo, previous);
  const sources: SyncSources = { previous, t3Commit, previousT3: base?.t3Parent };
  return sources;
});

/** `T3 short-id subject` lines for what came in from T3 since the previous sync. */
export const incomingCommits = Effect.fn("sync.incomingCommits")(function* (
  repo: string,
  sources: SyncSources,
) {
  const range = sources.previousT3
    ? [`${sources.previousT3}..${sources.t3Commit}`]
    : ["-n", "20", sources.t3Commit];
  const out = yield* gitOk(repo, ["log", "--no-merges", "--format=%h %s", ...range, "--"]);
  return out.split("\n").filter(Boolean);
});

export type CandidateCommit = {
  removed: ReadonlyArray<string>;
  patches: ReadonlyArray<PatchResult>;
  /** The first patch that did not apply; the candidate is incomplete and has no commit. */
  failedPatch?: PatchResult;
  /** The candidate committed with its two parents; not on any branch until it is pushed. */
  commit?: string;
  /** The candidate's tree is the previous Orbicient commit's tree: there is nothing new to ship. */
  unchanged?: true;
};

/**
 * Builds T3's commit with the layer in `layerDir` (catalogs regenerated with `repo`'s installed
 * dependencies, as verify does), puts the layer in orbicient/ and commits the tree with the
 * previous Orbicient commit and the T3 commit as parents.
 */
export const buildCandidateCommit = Effect.fn("sync.buildCandidateCommit")(function* (
  repo: string,
  sources: SyncSources,
  layerDir: string,
  generateCatalogs: CatalogGenerator = regenerateCatalogs,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* withWorktree(repo, sources.t3Commit, (tree) =>
    Effect.gen(function* () {
      const build = yield* buildCandidate(tree, layerDir, {
        regenerateCatalogs: true,
        generateCatalogs,
      });
      const failedPatch = build.patches.find((patch) => patch.result !== "applied");
      if (failedPatch) {
        const incomplete: CandidateCommit = {
          removed: build.removed,
          patches: build.patches,
          failedPatch,
        };
        return incomplete;
      }
      // T3's own orbicient/ folder, if it ever has one, gives way to the layer.
      yield* fs.remove(path.join(tree, "orbicient"), { recursive: true, force: true });
      yield* fs.copy(path.join(layerDir, "orbicient"), path.join(tree, "orbicient"));
      const treeId = yield* snapshotTree(tree);
      const previousTree = yield* gitOk(repo, ["rev-parse", sources.previous + "^{tree}"]);
      if (previousTree.trim() === treeId) {
        const same: CandidateCommit = {
          removed: build.removed,
          patches: build.patches,
          commit: sources.previous,
          unchanged: true,
        };
        return same;
      }
      const message = `chore(sync): T3 ${sources.t3Commit.slice(0, 10)}`;
      const commit = yield* gitOk(repo, [
        "commit-tree",
        treeId,
        "-p",
        sources.previous,
        "-p",
        sources.t3Commit,
        "-m",
        message,
        "-m",
        syncTrailer(sources.t3Commit),
      ]);
      const built: CandidateCommit = {
        removed: build.removed,
        patches: build.patches,
        commit: commit.trim(),
      };
      return built;
    }),
  ).pipe(
    Effect.mapError((error) =>
      error._tag === "LayerError" ? error : new LayerError({ message: error.message }),
    ),
  );
});

const CODE = /\.(?:[cm]?[jt]sx?)$/;
const TEST = /\.test\.[cm]?[jt]sx?$/;

/** The own files' tests and the tests beside every own or patched file, as present in `tree`. */
export const layerTestFiles = Effect.fn("sync.layerTestFiles")(function* (
  tree: string,
  layerDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const owned = path.join(layerDir, "orbicient/files");
  const ownFiles = (yield* fs.exists(owned))
    ? (yield* fs.readDirectory(owned, { recursive: true })).map((file) =>
        file.split(path.sep).join("/"),
      )
    : [];
  const { seriesFile, names } = yield* readPatchSeries(layerDir);
  const patched: string[] = [];
  for (const name of names) {
    const text = yield* fs.readFileString(path.join(path.dirname(seriesFile), name));
    for (const match of text.matchAll(/^\+\+\+ b\/(.+)$/gm)) patched.push(match[1]!);
  }
  const tests = new Set(ownFiles.filter((file) => TEST.test(file)));
  for (const file of [...ownFiles, ...patched].filter((file) => CODE.test(file))) {
    const dir = path.dirname(file);
    const prefix = path.basename(file).replace(CODE, "") + ".";
    const entries = yield* fs
      .readDirectory(path.join(tree, dir))
      .pipe(Effect.orElseSucceed((): string[] => []));
    for (const entry of entries)
      if (entry.startsWith(prefix) && TEST.test(entry)) tests.add(path.join(dir, entry));
  }
  return [...tests].sort();
});

const GUARD_HOLDS: Record<string, Hold> = {
  "new-address": "new-address",
  dependency: "new-library",
};

/** Holds the guard's report raises: each category that stops the sync, with its hit lines. */
export const guardHolds = (output: string): HoldReason[] => {
  const holds: HoldReason[] = [];
  for (const section of output.split(/\n(?=\S+ \(\d+\) — )/)) {
    const header = /^(\S+) \((\d+)\) — /.exec(section.trimStart());
    const hold = header ? GUARD_HOLDS[header[1]!] : undefined;
    if (!header || !hold || header[2] === "0") continue;
    const hits = section
      .split("\n")
      .filter((line) => line.startsWith("  "))
      .map((line) => line.trim());
    holds.push({ hold, reason: hits.join("; ") });
  }
  return holds;
};

/**
 * The quick checks on a checkout of the candidate: dependencies, the guard (packages compared with
 * the previous Orbicient commit), typecheck, the tests around the layer, lint, translations, icons.
 */
export const runQuickChecks = Effect.fn("sync.runQuickChecks")(function* (
  tree: string,
  layerDir: string,
  previous: string,
  exec: Exec,
) {
  const checks: CheckResult[] = [];
  const run = Effect.fn("sync.check")(function* (name: string, command: ReadonlyArray<string>) {
    const result = { name, ...(yield* exec(tree, command)) };
    checks.push(result);
    return result;
  });
  const dependencies = yield* run("dependencies", ["vp", "i", "--frozen-lockfile"]);
  if (!dependencies.ok) return { checks, holds: [] };
  const guard = yield* run("guard", [
    "node",
    "scripts/forbidden-patterns-check.ts",
    "--packages-since",
    previous,
  ]);
  yield* run("typecheck", ["vp", "run", "typecheck"]);
  const tests = yield* layerTestFiles(tree, layerDir);
  if (tests.length > 0)
    yield* run(`layer tests (${tests.length} files)`, [
      "vp",
      "test",
      "run",
      "--passWithNoTests",
      ...tests,
    ]);
  yield* run("lint", ["vp", "run", "lint"]);
  yield* run("i18n", ["vp", "run", "i18n:check"]);
  yield* run("icons", ["vp", "run", "icons:check"]);
  return { checks, holds: guard.ok ? [] : guardHolds(guard.output) };
});

const UNNAMED = "(the suite failed without naming a failing test)";

/** Failing test names in a vitest run's output (`file > suite > test`), without project labels. */
export const failingTests = (result: CommandResult) => {
  const plain = result.output.replace(/\u001b\[[0-9;]*m/g, "");
  const names = new Set<string>();
  for (const match of plain.matchAll(
    /\bFAIL\s+(?:\|[^|\n]+\|\s+)?(\S+\.(?:test|spec)\.[cm]?[jt]sx?\s+>\s+.+?)\s*$/gm,
  ))
    names.add(match[1]!);
  if (!result.ok && names.size === 0) names.add(UNNAMED);
  return [...names].sort();
};

const fullSuite = (tree: string, exec: Exec) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-sync-home-" });
      return yield* exec(tree, ["vp", "run", "-r", "test"], { HOME: home });
    }),
  );

const T3Baseline = Schema.fromJsonString(
  Schema.Struct({ t3Commit: Schema.String, failures: Schema.Array(Schema.String) }),
);
const decodeT3Baseline = Schema.decodeEffect(T3Baseline);
const encodeT3Baseline = Schema.encodeEffect(T3Baseline);
const decodeMachineBaseline = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      failures: Schema.Array(Schema.Struct({ test: Schema.String, reason: Schema.String })),
    }),
  ),
);

/**
 * T3's own failing tests at `t3Commit`, from its unlayered tree under a scratch HOME. Cached per
 * T3 commit in `stateDir`, so the unlayered suite runs only when T3 moved.
 */
export const t3Baseline = Effect.fn("sync.t3Baseline")(function* (
  repo: string,
  t3Commit: string,
  stateDir: string,
  exec: Exec,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(stateDir, "t3-baseline", t3Commit + ".json");
  if (yield* fs.exists(file)) {
    const cached = yield* decodeT3Baseline(yield* fs.readFileString(file));
    return cached.failures;
  }
  const failures = yield* withWorktree(
    repo,
    t3Commit,
    (tree) =>
      Effect.gen(function* () {
        const install = yield* exec(tree, ["vp", "i", "--frozen-lockfile"]);
        if (!install.ok)
          return yield* new LayerError({
            message: `T3 ${t3Commit} did not install, so its baseline is unknown:\n${tail(install.output)}`,
          });
        return failingTests(yield* fullSuite(tree, exec));
      }),
    { linkDependencies: false },
  );
  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* fs.writeFileString(file, yield* encodeT3Baseline({ t3Commit, failures }));
  return failures;
});

/** The machine baseline: tests known to fail on this machine, kept in the layer. */
export const machineBaseline = Effect.fn("sync.machineBaseline")(function* (layerDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(layerDir, "orbicient/test-baseline.json");
  if (!(yield* fs.exists(file))) return [];
  const baseline = yield* decodeMachineBaseline(yield* fs.readFileString(file));
  return baseline.failures.map((failure) => failure.test);
});

/** The full suite on the candidate; any failure in neither baseline holds the sync. */
export const runFullTests = Effect.fn("sync.runFullTests")(function* (
  tree: string,
  baseline: ReadonlyArray<string>,
  exec: Exec,
) {
  const result = yield* fullSuite(tree, exec);
  const known = new Set(baseline.filter((name) => name !== UNNAMED));
  const beyond = failingTests(result).filter((name) => !known.has(name));
  const check: CheckResult = {
    name: "full suite",
    ok: beyond.length === 0,
    output: beyond.length === 0 ? "" : tail(result.output),
  };
  const holds: HoldReason[] = beyond.map((name) => ({
    hold: "tests-beyond-baseline",
    reason: name,
  }));
  return { check, holds };
});

/** Pushes the sync commit to Orbicient's branch; never forced, so a moved branch fails it. */
export const pushSync = Effect.fn("sync.push")(function* (
  repo: string,
  commit: string,
  remote: string,
  branch: string,
) {
  yield* gitOk(repo, ["push", "-q", remote, `${commit}:refs/heads/${branch}`]);
});

const tail = (output: string, lines = 40) => output.trimEnd().split("\n").slice(-lines).join("\n");

export type SyncReport = {
  mode: "quick" | "full";
  time: string;
  result: Omit<SyncResult, "reportPath">;
  sources?: SyncSources;
  incoming: ReadonlyArray<string>;
  candidate?: CandidateCommit;
  checks: ReadonlyArray<CheckResult>;
  holds: ReadonlyArray<HoldReason>;
  error?: string;
};

const MAX_INCOMING = 100;

export const renderReport = (report: SyncReport) => {
  const { result, sources, candidate } = report;
  const short = (commit: string | undefined) => (commit ? "`" + commit.slice(0, 10) + "`" : "none");
  const lines = [
    `## ${report.time} — ${result.status}${result.label ? ` (${result.label})` : ""}, ${report.mode} run`,
    "",
    `- T3: ${short(result.t3Commit)} (previous sync on ${short(sources?.previousT3)})`,
    `- Orbicient: ${
      result.orbicientCommit
        ? `${short(result.orbicientCommit)}${candidate?.unchanged ? " (unchanged; nothing new to commit)" : ` on top of ${short(sources?.previous)}`}`
        : `kept ${short(sources?.previous)}`
    }`,
  ];
  if (report.error) lines.push("", "### Error", "", "```", report.error, "```");
  if (report.holds.length > 0) {
    lines.push("", "### Holds", "");
    for (const hold of report.holds) lines.push(`- ${hold.hold}: ${hold.reason}`);
  }
  if (sources) {
    lines.push("", `### From T3 (${report.incoming.length} commits)`, "");
    for (const commit of report.incoming.slice(0, MAX_INCOMING)) lines.push(`- ${commit}`);
    if (report.incoming.length > MAX_INCOMING)
      lines.push(`- and ${report.incoming.length - MAX_INCOMING} more`);
    if (report.incoming.length === 0) lines.push("- nothing new");
  }
  if (candidate) {
    lines.push("", `### Removed by the layer (${candidate.removed.length} files)`, "");
    for (const file of candidate.removed) lines.push(`- ${file}`);
    lines.push("", "### Patches", "");
    for (const patch of candidate.patches)
      lines.push(`- ${patch.name}: ${patch.result}${patch.contextMoved ? " (context moved)" : ""}`);
  }
  if (report.checks.length > 0) {
    lines.push("", "### Checks", "");
    for (const check of report.checks) lines.push(`- ${check.name}: ${check.ok ? "pass" : "FAIL"}`);
    for (const check of report.checks.filter((check) => !check.ok && check.output.trim()))
      lines.push("", `${check.name} output (last lines):`, "", "```", tail(check.output), "```");
  }
  return lines.join("\n") + "\n";
};

/** Appends the run's report to the day's file in `reportDir` and returns that file. */
export const writeReport = Effect.fn("sync.writeReport")(function* (
  reportDir: string,
  report: SyncReport,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(reportDir, report.time.slice(0, 10) + ".md");
  yield* fs.makeDirectory(reportDir, { recursive: true });
  const existing = (yield* fs.exists(file))
    ? yield* fs.readFileString(file)
    : `# Orbicient sync ${report.time.slice(0, 10)}\n`;
  yield* fs.writeFileString(file, existing + "\n" + renderReport(report));
  return file;
});

const statusOf = (holds: ReadonlyArray<HoldReason>, checks: ReadonlyArray<CheckResult>) =>
  holds.length > 0 ? "held" : checks.every((check) => check.ok) ? "shipped" : "failed";

/**
 * One sync: fetch T3 and Orbicient, build the candidate with the previous commit's layer, check it
 * on its own checkout, and push it as a two-parent commit when everything passes. Otherwise the
 * previous commit stays, and the report says why. It never touches the running app.
 */
export const runSync = Effect.fn("sync.run")(function* (options: SyncOptions) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repo = options.repo ?? (yield* repoRoot());
  const exec = options.exec ?? execCommand;
  const remotes = {
    originRemote: options.originRemote ?? "origin",
    branch: options.branch ?? "main",
    upstreamRemote: options.upstreamRemote ?? "upstream",
    upstreamBranch: options.upstreamBranch ?? "main",
  };
  const reportDir =
    options.reportDir ??
    path.join(
      yield* Config.String("HOME"),
      "dev-journal/orbicient-code/active/t3-strip-out/sync-reports",
    );
  const stateDir = options.stateDir ?? path.join(repo, ".orbicient-dev/sync");
  const time = DateTime.formatIso(yield* DateTime.now);

  const report: SyncReport = {
    mode: options.mode,
    time,
    result: { status: "failed", t3Commit: "", holds: [] },
    incoming: [],
    checks: [],
    holds: [],
  };
  const sync = Effect.scoped(
    Effect.gen(function* () {
      const sources = yield* fetchSources(repo, remotes);
      report.sources = sources;
      report.result.t3Commit = sources.t3Commit;
      report.incoming = yield* incomingCommits(repo, sources);
      const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-sync-" });
      const layerDir = yield* extractLayer(repo, sources.previous, scratch);
      const candidate = yield* buildCandidateCommit(
        repo,
        sources,
        layerDir,
        options.generateCatalogs,
      );
      report.candidate = candidate;
      if (candidate.failedPatch || !candidate.commit) {
        const patch = candidate.failedPatch;
        report.holds = [
          {
            hold: "patch-unrepaired",
            reason: patch ? `${patch.name} ${patch.result}` : "the candidate was not built",
          },
        ];
        return;
      }
      const commit = candidate.commit;
      yield* withWorktree(
        repo,
        commit,
        (tree) =>
          Effect.gen(function* () {
            const quick = yield* runQuickChecks(tree, layerDir, sources.previous, exec);
            report.checks = quick.checks;
            report.holds = quick.holds;
            if (options.mode !== "full" || statusOf(quick.holds, quick.checks) !== "shipped")
              return;
            const baseline = [
              ...(yield* t3Baseline(repo, sources.t3Commit, stateDir, exec)),
              ...(yield* machineBaseline(layerDir)),
            ];
            const full = yield* runFullTests(tree, baseline, exec);
            report.checks = [...report.checks, full.check];
            report.holds = full.holds;
          }),
        { linkDependencies: false },
      );
      const status = statusOf(report.holds, report.checks);
      if (status !== "shipped") return;
      if (!candidate.unchanged) yield* pushSync(repo, commit, remotes.originRemote, remotes.branch);
      report.result.orbicientCommit = commit;
      report.result.label = options.mode === "full" ? "fully tested" : "quick-checked";
    }),
  ).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        report.error = error.message;
      }),
    ),
  );
  yield* sync;
  report.result.holds = [...new Set(report.holds.map((hold) => hold.hold))];
  report.result.status = report.error ? "failed" : statusOf(report.holds, report.checks);
  const reportPath = yield* writeReport(reportDir, report);
  const result: SyncResult = { ...report.result, reportPath };
  return result;
});

const command = Command.make(
  "orbicient-sync",
  {
    full: Flag.Boolean("full").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Also run the full test suite against T3's baseline."),
    ),
  },
  ({ full }) =>
    runSync({ mode: full ? "full" : "quick" }).pipe(
      Effect.flatMap((result) =>
        Effect.gen(function* () {
          yield* Console.log(
            `orbicient:sync ${result.status}${result.label ? ` (${result.label})` : ""}` +
              `${result.holds.length > 0 ? `, holds: ${result.holds.join(", ")}` : ""}` +
              `\nreport: ${result.reportPath}`,
          );
          if (result.status === "failed") process.exitCode = 1;
        }),
      ),
      Effect.catch((error) =>
        Console.error("orbicient:sync failed: " + String(error)).pipe(
          Effect.andThen(Effect.sync(() => (process.exitCode = 1))),
        ),
      ),
    ),
).pipe(
  Command.withDescription(
    "Sync Orbicient with T3: fetch, build the candidate, check it, and push it as a two-parent commit when it passes.",
  ),
);

if (import.meta.main)
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
