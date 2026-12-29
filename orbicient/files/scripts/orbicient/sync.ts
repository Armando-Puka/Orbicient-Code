#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type { ForbiddenCategory } from "../forbidden-patterns-check.ts";
import { brandText, loadBrandRules, matchesAny, regenerateCatalogs } from "./brand.ts";
import {
  type CatalogGenerator,
  buildCandidate,
  changedPaths,
  extractLayer,
  layeredBase,
  repoRoot,
  snapshotTree,
  stripCandidate,
  syncTrailer,
  withLinkedDependencies,
  withWorktree,
} from "./candidate.ts";
import {
  LayerError,
  type LayerManifest,
  type PatchResult,
  git,
  gitOk,
  readLayerManifest,
  readPatchSeries,
} from "./layer.ts";
import { refreshLayer } from "./refreshLayer.ts";

export type Hold =
  | "privacy-repair"
  | "privacy-guard"
  | "removal-unmatched"
  | "new-address"
  | "new-library"
  | "tests-beyond-baseline"
  | "patch-unrepaired"
  | "checks-unrepaired";

export type SyncResult = {
  /** `skipped`: another sync was running, so this one did nothing. */
  status: "shipped" | "held" | "failed" | "skipped";
  t3Commit: string;
  orbicientCommit?: string;
  label?: "quick-checked" | "fully tested";
  holds: Hold[];
  /** The local branch holding an agent repair the sync kept back for the owner. */
  heldRepair?: string;
  reportPath: string;
};

export type CommandResult = { ok: boolean; output: string };
export type CheckResult = CommandResult & { name: string };
export type HoldReason = { hold: Hold; reason: string };

export type ExecOptions = { env?: Record<string, string>; timeout?: Duration.Input };

/**
 * Runs `command` in `dir`. The default spawns it, and past `timeout` stops it and fails; tests
 * pass a stand-in.
 */
export type Exec = (
  dir: string,
  command: ReadonlyArray<string>,
  options?: ExecOptions,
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
  /** The design the repair agent reads; defaults to the journal's THIN-LAYER-DESIGN.md. */
  designFile?: string;
  exec?: Exec;
  generateCatalogs?: CatalogGenerator;
  /** Time limits per step, over {@link DEFAULT_TIMEOUTS}. */
  timeouts?: Partial<Timeouts>;
};

export type Step =
  | "fetch"
  | "build"
  | "dependencies"
  | "guard"
  | "typecheck"
  | "layer tests"
  | "lint"
  | "i18n"
  | "icons"
  | "full suite"
  | "repair"
  | "push";
export type Timeouts = Record<Step, Duration.Input>;

export const DEFAULT_TIMEOUTS: Timeouts = {
  fetch: "10 minutes",
  build: "30 minutes",
  dependencies: "20 minutes",
  guard: "10 minutes",
  typecheck: "30 minutes",
  "layer tests": "30 minutes",
  lint: "20 minutes",
  i18n: "10 minutes",
  icons: "10 minutes",
  "full suite": "3 hours",
  repair: "45 minutes",
  push: "5 minutes",
};

const ranLonger = (timeout: Duration.Input) =>
  `ran longer than ${Duration.format(Duration.fromInputUnsafe(timeout))} and was stopped`;

/** Fails `effect` with a LayerError once it runs past `timeout`; interrupting it stops its processes. */
const withTimeout =
  (step: Step, timeout: Duration.Input) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () => Effect.fail(new LayerError({ message: `${step} ${ranLonger(timeout)}` })),
      }),
    );

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

/** Spawns `command` with stdout and stderr merged and colour codes removed. */
export const execCommand: Exec = (dir, command, options = {}) =>
  Effect.suspend(() => {
    let output = "";
    const plain = () => output.replace(ANSI, "");
    const run = Effect.scoped(
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const [name = "", ...args] = command;
        const handle = yield* spawner.spawn(
          ChildProcess.make(name, args, {
            cwd: dir,
            ...(options.env ? { env: options.env, extendEnv: true } : {}),
            forceKillAfter: "5 seconds",
          }),
        );
        const [, exit] = yield* Effect.all(
          [
            Stream.runForEach(Stream.decodeText(handle.all), (chunk) =>
              Effect.sync(() => {
                output += chunk;
              }),
            ),
            handle.exitCode,
          ],
          { concurrency: 2 },
        );
        return { ok: exit === 0, output: plain() };
      }),
    );
    const { timeout } = options;
    return (
      timeout === undefined
        ? run
        : run.pipe(
            Effect.timeoutOrElse({
              duration: timeout,
              orElse: () =>
                Effect.sync(() => ({
                  ok: false,
                  output: `${plain().trimEnd()}\n(${command.join(" ")} ${ranLonger(timeout)})`,
                })),
            }),
          )
    ).pipe(
      Effect.catch((error) => Effect.succeed({ ok: false, output: `${plain()}${String(error)}` })),
    );
  });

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
  /** `removePaths` entries that matched nothing in T3's tree: T3 moved or deleted what they strip. */
  unmatched: ReadonlyArray<string>;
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
          unmatched: build.unmatched,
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
          unmatched: build.unmatched,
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
        unmatched: build.unmatched,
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

const layerSources = Effect.fn("sync.layerSources")(function* (layerDir: string) {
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
  return [...new Set([...ownFiles, ...patched].filter((file) => CODE.test(file)))].sort();
});

/** The layer's tests and tests next to each file it changes. */
export const layerTestFiles = Effect.fn("sync.layerTestFiles")(function* (
  tree: string,
  layerDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sources = yield* layerSources(layerDir);
  const tests = new Set(sources.filter((file) => TEST.test(file)));
  for (const file of sources) {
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

/** Every guard category but T3's name waits for the owner; a repair never sees these hits. */
const GUARD_HOLDS: Record<Exclude<ForbiddenCategory, "t3-name">, Hold> = {
  "other-app-secrets": "privacy-guard",
  "private-endpoints": "privacy-guard",
  "other-app-folders": "privacy-guard",
  telemetry: "privacy-guard",
  "t3-fetch": "privacy-guard",
  connect: "privacy-guard",
  "t3-identity": "privacy-guard",
  "native-loader": "privacy-guard",
  "new-address": "new-address",
  dependency: "new-library",
};

const guardHold = (category: string): Hold | undefined =>
  category === "t3-name"
    ? undefined
    : // A category the guard gained after this script was written counts as privacy.
      ((GUARD_HOLDS as Record<string, Hold>)[category] ?? "privacy-guard");

const GUARD_SUMMARY = /^\d+ forbidden hits in \d+ files /m;

/**
 * Holds the guard's report raises: each category that stops the sync, with its hit lines. A failed
 * guard with no report (it crashed, or could not start) holds too, since nothing was checked.
 */
export const guardHolds = (output: string): HoldReason[] => {
  if (!GUARD_SUMMARY.test(output))
    return [
      {
        hold: "privacy-guard",
        reason: `the guard gave no report, so nothing was checked; its last lines:\n${tail(
          output,
          15,
        )
          .split("\n")
          .map((line) => "    " + line)
          .join("\n")}`,
      },
    ];
  const holds: HoldReason[] = [];
  for (const section of output.split(/\n(?=\S+ \(\d+\) — )/)) {
    const header = /^(\S+) \((\d+)\) — /.exec(section.trimStart());
    const hold = header ? guardHold(header[1]!) : undefined;
    if (!header || !hold || header[2] === "0") continue;
    const hits = section
      .split("\n")
      .filter((line) => line.startsWith("  "))
      .map((line) => line.trim())
      .join("; ");
    holds.push({ hold, reason: hold === "privacy-guard" ? `${header[1]}: ${hits}` : hits });
  }
  return holds;
};

/**
 * The quick checks on a checkout of the candidate: the guard (packages compared with the previous
 * Orbicient commit), dependencies, typecheck, the tests around the layer, lint, translations, icons.
 * The guard runs before the install, on `repo`'s installed dependencies, so a library the owner has
 * not approved is never installed; any hold it raises ends the checks there.
 */
export const runQuickChecks = Effect.fn("sync.runQuickChecks")(function* (
  repo: string,
  tree: string,
  layerDir: string,
  previous: string,
  exec: Exec,
  timeouts: Timeouts = DEFAULT_TIMEOUTS,
) {
  const checks: CheckResult[] = [];
  const run = Effect.fn("sync.check")(function* (
    step: Step,
    command: ReadonlyArray<string>,
    options: { name?: string; env?: Record<string, string> } = {},
  ) {
    const result = {
      name: options.name ?? step,
      ...(yield* exec(tree, command, {
        ...(options.env ? { env: options.env } : {}),
        timeout: timeouts[step],
      })),
    };
    checks.push(result);
    return result;
  });
  const guard = yield* withLinkedDependencies(
    repo,
    tree,
    run("guard", ["node", "scripts/forbidden-patterns-check.ts", "--packages-since", previous]),
  );
  const holds = guard.ok ? [] : guardHolds(guard.output);
  if (holds.length > 0) return { checks, holds };
  const dependencies = yield* run("dependencies", ["vp", "i", "--frozen-lockfile"]);
  if (!dependencies.ok) return { checks, holds };
  const sources = yield* layerSources(layerDir);
  const check = [
    "vp",
    "exec",
    "effect-tsgo",
    "vp",
    "check",
    "--no-fmt",
    "--no-error-on-unmatched-pattern",
  ];
  if (sources.length > 0) yield* run("typecheck", [...check, "--no-lint", ...sources]);
  const tests = yield* layerTestFiles(tree, layerDir);
  if (tests.length > 0)
    yield* withScratchHome((home) =>
      run("layer tests", ["vp", "test", "run", "--passWithNoTests", ...tests], {
        name: `layer tests (${tests.length} files)`,
        env: { HOME: home },
      }),
    );
  if (sources.length > 0) yield* run("lint", [...check, ...sources]);
  yield* run("i18n", ["vp", "run", "i18n:check"]);
  yield* run("icons", ["vp", "run", "icons:check"]);
  return { checks, holds };
});

const UNNAMED = "(a failure no test name accounts for)";

const sumOf = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].reduce((sum, match) => sum + Number(match[1]), 0);

/**
 * Failing test names in `vp run -r test` output (`file > test`, or the file when it failed to
 * load), without project labels. Failures the names do not account for, per vitest's summaries
 * and vp's task count, add a marker no baseline excuses.
 */
export const failingTests = (result: CommandResult) => {
  const plain = result.output.replace(ANSI, "");
  const tests = new Set<string>();
  const files = new Set<string>();
  for (const match of plain.matchAll(
    /\bFAIL\s+(?:\|[^|\n]+\|\s+)?(\S+\.(?:test|spec)\.[cm]?[jt]sx?)(?:\s+>\s+(.+?)|\s+\[[^\]\n]*\])\s*$/gm,
  )) {
    files.add(match[1]!);
    if (match[2]) tests.add(`${match[1]} > ${match[2]}`);
  }
  const failedFiles = sumOf(plain, /\bTest Files\s+(\d+) failed/g);
  const failedTests = sumOf(plain, /^\s*Tests\s+(\d+) failed/gm);
  const errors = sumOf(plain, /^\s*Errors\s+(\d+) errors?/gm);
  const failingRuns = [...plain.matchAll(/\bTest Files\s+\d+ failed/g)].length;
  const tasks = /\bvp run: (\d+)\/(\d+) successful/.exec(plain);
  const failedTasks = tasks ? Number(tasks[2]) - Number(tasks[1]) : undefined;
  const accounted =
    errors === 0 &&
    files.size >= failedFiles &&
    tests.size >= failedTests &&
    (result.ok || (failedTasks !== undefined && failedTasks > 0 && failedTasks <= failingRuns));
  const names = [
    ...[...files].filter((file) => ![...tests].some((test) => test.startsWith(file + " > "))),
    ...tests,
  ];
  if (!accounted) names.push(UNNAMED);
  return names.sort();
};

const withScratchHome = <A, E, R>(use: (home: string) => Effect.Effect<A, E, R>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      return yield* use(yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-sync-home-" }));
    }),
  );

const fullSuite = (tree: string, exec: Exec, timeout: Duration.Input) =>
  withScratchHome((home) =>
    exec(tree, ["vp", "run", "-r", "test"], { env: { HOME: home }, timeout }),
  );

/** Writes `text` to `file` through a temporary file and a rename, so no reader sees half of it. */
const writeAtomic = Effect.fn("sync.writeAtomic")(function* (file: string, text: string) {
  const fs = yield* FileSystem.FileSystem;
  const temp = `${file}.${process.pid}.tmp`;
  yield* fs.writeFileString(temp, text);
  yield* fs.rename(temp, file);
});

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
 * T3's own failing tests at `t3Commit`, from its tree with only the layer's removals and lockfile
 * step applied, under a scratch HOME, so nothing the layer strips is installed or run. Failures
 * caused only by an import of a removed path land here too. Cached per T3 commit and removal list
 * in `stateDir`, so this suite runs only when either moved.
 */
export const t3Baseline = Effect.fn("sync.t3Baseline")(function* (
  repo: string,
  t3Commit: string,
  layerDir: string,
  stateDir: string,
  exec: Exec,
  timeouts: Timeouts = DEFAULT_TIMEOUTS,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { removePaths } = yield* readLayerManifest(layerDir);
  const removals = (yield* gitOk(repo, ["hash-object", "--stdin"], removePaths.join("\n"))).slice(
    0,
    16,
  );
  const file = path.join(stateDir, "t3-baseline-stripped", `${t3Commit}-${removals}.json`);
  if (yield* fs.exists(file)) {
    const cached = yield* decodeT3Baseline(yield* fs.readFileString(file));
    return cached.failures;
  }
  const failures = yield* withWorktree(
    repo,
    t3Commit,
    (tree) =>
      Effect.gen(function* () {
        yield* stripCandidate(tree, layerDir);
        const install = yield* exec(tree, ["vp", "i", "--frozen-lockfile"], {
          timeout: timeouts.dependencies,
        });
        if (!install.ok)
          return yield* new LayerError({
            message: `T3 ${t3Commit} without the layer's removals did not install, so its baseline is unknown:\n${tail(install.output)}`,
          });
        return failingTests(yield* fullSuite(tree, exec, timeouts["full suite"]));
      }),
    { linkDependencies: false },
  );
  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* writeAtomic(file, yield* encodeT3Baseline({ t3Commit, failures }));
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

/**
 * T3's failing test names as the layered tree names them: each name stays as T3 wrote it and is
 * also listed branded, since branding renames text only in the files it covers.
 */
export const brandBaseline = Effect.fn("sync.brandBaseline")(function* (
  layerDir: string,
  names: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(layerDir, "orbicient/brand.json");
  if (!(yield* fs.exists(file))) return names;
  const rules = yield* loadBrandRules(file);
  return [...new Set(names.flatMap((name) => [name, brandText(rules, name)]))];
});

/** The full suite on the candidate; any failure in neither baseline holds the sync. */
export const runFullTests = Effect.fn("sync.runFullTests")(function* (
  tree: string,
  baseline: ReadonlyArray<string>,
  exec: Exec,
  timeout: Duration.Input = DEFAULT_TIMEOUTS["full suite"],
) {
  const result = yield* fullSuite(tree, exec, timeout);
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

export const REPAIR_MODEL = "claude-opus-5-5";
export const REPAIR_EFFORT = "medium";

// File tools only: the agent runs no commands, so it cannot push, install or run code it wrote.
// The sync's own rebuild and checks decide whether a repair works.
const REPAIR_TOOLS = ["Read", "Edit", "Write", "Glob", "Grep"];

const REPAIR_DENIED = [
  "WebFetch",
  "WebSearch",
  "Read(~/.orbicient/**)",
  "Read(~/.t3/**)",
  "Read(~/.claude/**)",
  "Read(~/.codex/**)",
];

/** Finds the agent's command on the PATH the sync runs with (launchd's, for the scheduled job). */
const AGENT_LOOKUP = ["/bin/sh", "-c", "command -v claude"];

const AGENT_UNAVAILABLE =
  "agent unavailable: the claude command is not on this sync's PATH, so agent repairs are off. Run `vp run orbicient:schedule -- install` again from a shell where claude is found.";

/** Keeps the Claude Code CLI from sending its own usage and error reports. */
const AGENT_ENV = { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };

/**
 * The headless Claude Code run for a repair, started in the repair checkout. Only the file tools
 * are offered and anything else is refused without asking; `--restricted` ignores settings files
 * (T3's tree could carry some) and keeps the file tools in the checkout and `readDirs`, and
 * `--strict-mcp-config` with no config starts no MCP server.
 */
export const repairAgentCommand = (prompt: string, readDirs: ReadonlyArray<string>) => [
  "claude",
  "-p",
  prompt,
  "--model",
  REPAIR_MODEL,
  "--effort",
  REPAIR_EFFORT,
  "--restricted",
  "--tools",
  REPAIR_TOOLS.join(","),
  "--permission-mode",
  "dontAsk",
  "--permission-prompts",
  "none",
  "--allowedTools",
  REPAIR_TOOLS.join(","),
  "--disallowedTools",
  REPAIR_DENIED.join(","),
  "--strict-mcp-config",
  "--disable-slash-commands",
  "--no-session-persistence",
  ...readDirs.flatMap((dir) => ["--add-dir", dir]),
];

const CONFLICT_MARKER = /^\+(?:<{7}|>{7})(?: |$)/m;

const head = (text: string, lines = 400) => {
  const all = text.trimEnd().split("\n");
  return all.length <= lines
    ? all.join("\n")
    : [...all.slice(0, lines), `… ${all.length - lines} more lines`].join("\n");
};
const fence = (text: string) => "~~~~~\n" + text.trimEnd() + "\n~~~~~";
const quoted = (names: ReadonlyArray<string>) =>
  names.length === 0 ? "none" : names.map((name) => "`" + name + "`").join(", ");
const repairableText = (repairable: LayerManifest["repairable"]) => ({
  repairablePatches: quoted(repairable.patches),
  repairableFiles: quoted(repairable.files),
});

/**
 * Files a patch touches: its `diff --git` headers (the only line a binary, mode-only or empty-file
 * change has; patches are written without renames, so both sides name one path) and its
 * `--- a/` and `+++ b/` lines.
 */
const patchPaths = (text: string) =>
  [
    ...new Set([
      ...[...text.matchAll(/^diff --git a\/(.+) b\/\1$/gm)].map((match) => match[1]!),
      ...[...text.matchAll(/^(?:\+\+\+ b|--- a)\/(.+)$/gm)].map((match) => match[1]!),
    ]),
  ].sort();

/** The fixed prompt in repair-prompt.md, filled in. */
export const repairPrompt = Effect.fn("sync.repairPrompt")(function* (parts: {
  failure: string;
  t3Change: string;
  design: string;
  repairablePatches: string;
  repairableFiles: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const template = yield* fs.readFileString(
    yield* path.fromFileUrl(new URL("./repair-prompt.md", import.meta.url)),
  );
  return template.replace(
    /\{\{(failure|t3Change|design|repairablePatches|repairableFiles)\}\}/g,
    (_, key: keyof typeof parts) => parts[key],
  );
});

type Design = { dirs: string[]; text: string };

/** Copies the design next to the run's scratch files, the one place outside its checkout the agent may read. */
const stageDesign = Effect.fn("sync.stageDesign")(function* (designFile: string, scratch: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(designFile))) {
    const missing: Design = {
      dirs: [],
      text: "The design is not on this machine; the constraints below are what binds you.",
    };
    return missing;
  }
  const dir = path.join(scratch, "design");
  const file = path.join(dir, path.basename(designFile));
  yield* fs.makeDirectory(dir, { recursive: true });
  yield* fs.copyFile(designFile, file);
  const design: Design = {
    dirs: [dir],
    text: `The design is at ${file}. Read its sections on the layer and on the sync before you start.`,
  };
  return design;
});

type Repaired = { agent?: CommandResult; layerDir?: string; failure?: string };

type RepairContext = {
  repo: string;
  sources: SyncSources;
  layerDir: string;
  scratch: string;
  exec: Exec;
  timeout: Duration.Input;
  design: Design;
  repairable: LayerManifest["repairable"];
};

const runAgent = (context: RepairContext, tree: string, prompt: string) =>
  context.exec(tree, repairAgentCommand(prompt, context.design.dirs), {
    env: AGENT_ENV,
    timeout: context.timeout,
  });

/**
 * Has the agent repair a patch that no longer applies, in a checkout of T3's commit with the series
 * applied up to it and the patch applied as far as it goes. Its edits become layer data: edits to
 * own files are copied back, every other edit is the regenerated patch.
 */
export const repairPatch = Effect.fn("sync.repairPatch")(function* (
  context: RepairContext,
  failed: PatchResult,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { repo, sources, layerDir, scratch } = context;
  const { seriesFile, names } = yield* readPatchSeries(layerDir);
  const seriesPath = path.relative(layerDir, seriesFile);
  const patchPath = path.join(path.dirname(seriesPath), failed.name);
  const patchText = yield* fs.readFileString(path.join(layerDir, patchPath));
  const range = sources.previousT3
    ? [`${sources.previousT3}..${sources.t3Commit}`]
    : ["-n", "5", sources.t3Commit];
  const t3Change = yield* gitOk(repo, [
    "log",
    "--no-merges",
    "-p",
    "--format=commit %h %s",
    ...range,
    "--",
    ...patchPaths(patchText).map((file) => ":(literal)" + file),
  ]);
  const prompt = yield* repairPrompt({
    failure: `Patch \`${failed.name}\` no longer applies to T3's new code (${failed.result}). The patch:\n\n${fence(head(patchText))}`,
    t3Change: t3Change.trim()
      ? `What T3 changed in the patch's files since the previous sync:\n\n${fence(head(t3Change))}`
      : "No T3 commit since the previous sync touched the patch's files; the patches before it moved them.",
    design: context.design.text,
    ...repairableText(context.repairable),
  });

  const upTo = path.join(scratch, "up-to-failing");
  yield* fs.copy(layerDir, upTo);
  yield* fs.writeFileString(
    path.join(upTo, seriesPath),
    names
      .slice(0, names.indexOf(failed.name))
      .map((name) => name + "\n")
      .join(""),
  );
  const { ownFilesDir } = yield* readLayerManifest(layerDir);
  // The agent's checkout links no dependencies: writes through a link would land in `repo`'s.
  return yield* withWorktree(
    repo,
    sources.t3Commit,
    (tree) =>
      Effect.gen(function* () {
        const build = yield* withLinkedDependencies(
          repo,
          tree,
          buildCandidate(tree, upTo, { regenerateCatalogs: false }),
        );
        const before = yield* snapshotTree(tree);
        yield* git(tree, [
          "apply",
          "--3way",
          "--whitespace=nowarn",
          path.join(layerDir, patchPath),
        ]);
        const agent = yield* runAgent(context, tree, prompt);
        if (!agent.ok) {
          const unfinished: Repaired = { agent, failure: "the agent did not finish" };
          return unfinished;
        }
        const after = yield* snapshotTree(tree);
        const own = new Set(build.copied);
        const repaired = path.join(scratch, "repaired");
        yield* fs.copy(layerDir, repaired);
        const patched: string[] = [];
        for (const { status, file } of yield* changedPaths(tree, before, after)) {
          if (!own.has(file)) {
            patched.push(file);
            continue;
          }
          const target = path.join(repaired, ownFilesDir, file);
          if (status === "deleted") yield* fs.remove(target);
          else yield* fs.copyFile(path.join(tree, file), target);
        }
        const text =
          patched.length === 0
            ? ""
            : yield* gitOk(tree, [
                "diff-tree",
                "-r",
                "-p",
                "--binary",
                "--full-index",
                "--no-renames",
                before,
                after,
                "--",
                ...patched.map((file) => ":(literal)" + file),
              ]);
        if (text === "") {
          const empty: Repaired = { agent, failure: `the agent's edits left ${failed.name} empty` };
          return empty;
        }
        if (CONFLICT_MARKER.test(text)) {
          const unresolved: Repaired = {
            agent,
            failure: `the agent left conflict markers in ${failed.name}`,
          };
          return unresolved;
        }
        yield* fs.writeFileString(path.join(repaired, patchPath), text);
        const done: Repaired = { agent, layerDir: repaired };
        return done;
      }),
    { linkDependencies: false },
  );
});

/**
 * Has the agent repair failed checks in a checkout of the candidate commit, then writes its edits
 * back into that checkout's layer with the refresh logic; edits no layer step owns become a new
 * patch at the end of the series.
 */
export const repairChecks = Effect.fn("sync.repairChecks")(function* (
  context: RepairContext,
  options: {
    commit: string;
    failed: ReadonlyArray<CheckResult>;
    incoming: ReadonlyArray<string>;
    newPatch: string;
    generateCatalogs?: CatalogGenerator;
  },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const prompt = yield* repairPrompt({
    failure: options.failed
      .map(
        (check) =>
          `Check \`${check.name}\` failed. Its output (last lines):\n\n${fence(tail(check.output, 150))}`,
      )
      .join("\n\n"),
    t3Change:
      options.incoming.length === 0
        ? "Nothing new came from T3; the layer changed since the previous sync."
        : `T3 commits since the previous sync (read them with \`git show <id>\`):\n\n${options.incoming
            .slice(0, MAX_INCOMING)
            .map((commit) => "- " + commit)
            .join("\n")}`,
    design: context.design.text,
    ...repairableText(context.repairable),
  });
  return yield* withWorktree(
    context.repo,
    options.commit,
    (tree) =>
      Effect.gen(function* () {
        const agent = yield* runAgent(context, tree, prompt);
        if (!agent.ok) {
          const unfinished: Repaired = { agent, failure: "the agent did not finish" };
          return unfinished;
        }
        // Linked only after the agent is done, for the rebuild that writes its edits into the layer.
        return yield* withLinkedDependencies(
          context.repo,
          tree,
          refreshLayer({
            repo: tree,
            newPatch: options.newPatch,
            ...(options.generateCatalogs ? { generateCatalogs: options.generateCatalogs } : {}),
          }),
        ).pipe(
          Effect.andThen(() => {
            const repaired = path.join(context.scratch, "repaired");
            return fs
              .copy(path.join(tree, "orbicient"), path.join(repaired, "orbicient"))
              .pipe(Effect.as<Repaired>({ agent, layerDir: repaired }));
          }),
          Effect.catch((error) =>
            Effect.succeed<Repaired>({
              agent,
              failure: `the agent's edits could not be written back into the layer: ${error.message}`,
            }),
          ),
        );
      }),
    { linkDependencies: false },
  );
});

const readLayerFiles = Effect.fn("sync.readLayerFiles")(function* (layerDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.join(layerDir, "orbicient");
  const files = new Map<string, string>();
  for (const entry of yield* fs.readDirectory(root, { recursive: true })) {
    const file = path.join(root, entry);
    if ((yield* fs.stat(file)).type !== "File") continue;
    files.set("orbicient/" + entry.split(path.sep).join("/"), yield* fs.readFileString(file));
  }
  return files;
});

/**
 * What a repair changed in the layer. It may change only the patches and own files the manifest's
 * `repairable` names, each patch in place and writing only the files it wrote before; everything
 * else it touched is listed in `privacy` and waits for the owner. `dropped` lists patches it took
 * out of the series or emptied.
 */
export const compareLayers = Effect.fn("sync.compareLayers")(function* (
  before: string,
  after: string,
) {
  const old = yield* readLayerFiles(before);
  const next = yield* readLayerFiles(after);
  const changed = [...new Set([...old.keys(), ...next.keys()])]
    .filter((file) => old.get(file) !== next.get(file))
    .sort();
  const { repairable, ownFilesDir, patchSeries } = yield* readLayerManifest(before);
  const patchDir = patchSeries.slice(0, patchSeries.lastIndexOf("/") + 1);
  const ownDir = ownFilesDir + "/";
  const oldSeries = (yield* readPatchSeries(before)).names;
  const newSeries = yield* readPatchSeries(after).pipe(
    Effect.map(({ names }) => names),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  );
  const dropped = oldSeries.filter(
    (name) => !newSeries.includes(name) || !next.get(patchDir + name)?.trim(),
  );
  const privacy: string[] = [];
  const protectedPaths = new Map<string, string>();
  for (const name of oldSeries)
    if (!matchesAny(name, repairable.patches))
      for (const written of patchPaths(old.get(patchDir + name) ?? ""))
        protectedPaths.set(written, name);
  const kept = oldSeries.filter((name) => newSeries.includes(name));
  if (kept.length !== newSeries.length || kept.some((name, index) => name !== newSeries[index]))
    privacy.push(`the patch series changed: ${newSeries.join(", ")}`);
  for (const file of changed) {
    if (file === patchSeries) continue;
    if (file.startsWith(patchDir) && file.endsWith(".patch")) {
      const name = file.slice(patchDir.length);
      if (dropped.includes(name)) continue;
      if (!matchesAny(name, repairable.patches)) {
        privacy.push(`${name} changed, and it is not a patch a repair may change`);
        continue;
      }
      const wrote = new Set(patchPaths(old.get(file) ?? ""));
      for (const written of patchPaths(next.get(file) ?? "")) {
        if (!wrote.has(written))
          privacy.push(`${name} now writes ${written}, which it did not before`);
        // A file a protected patch also writes could lose that patch's lines inside this one.
        const sharer = protectedPaths.get(written);
        if (sharer) privacy.push(`${name} writes ${written}, which ${sharer} also writes`);
      }
    } else if (
      !file.startsWith(ownDir) ||
      !matchesAny(file.slice(ownDir.length), repairable.files)
    ) {
      privacy.push(`${file} changed, and it is not a file a repair may change`);
    }
  }
  return { changed, privacy, dropped };
});

export type RepairReport = {
  /** What broke: the patch that no longer applied, or the checks that failed. */
  trigger: string;
  /** The checks of the candidate before the repair, when it got that far. */
  before: ReadonlyArray<CheckResult>;
  agent?: CommandResult;
  /** Why the repair produced nothing to rebuild. */
  failure?: string;
  changed: ReadonlyArray<string>;
  privacy: ReadonlyArray<string>;
  /** The local branch holding the rebuilt candidate the sync kept back. */
  heldBranch?: string;
};

export type SyncReport = {
  mode: "quick" | "full";
  time: string;
  result: Omit<SyncResult, "reportPath">;
  /** The sync that was already running when this one was skipped. */
  running?: SyncLock;
  sources?: SyncSources;
  incoming: ReadonlyArray<string>;
  candidate?: CandidateCommit;
  checks: ReadonlyArray<CheckResult>;
  holds: ReadonlyArray<HoldReason>;
  repair?: RepairReport;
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
  if (report.running)
    lines.push(
      "",
      `Another sync (pid ${report.running.pid}, started ${report.running.startedAt}) was running, so this one did nothing.`,
    );
  if (report.error) lines.push("", "### Error", "", "```", report.error, "```");
  if (report.holds.length > 0) {
    lines.push("", "### Holds", "");
    for (const hold of report.holds) lines.push(`- ${hold.hold}: ${hold.reason}`);
  }
  const { repair } = report;
  if (repair) {
    lines.push("", "### Repair", "", `- Trigger: ${repair.trigger}`);
    if (repair.before.length > 0)
      lines.push(
        `- Checks before the repair: ${repair.before.map((check) => `${check.name} ${check.ok ? "pass" : "FAIL"}`).join(", ")}`,
      );
    lines.push(
      `- Agent: ${repair.agent ? (repair.agent.ok ? "finished" : "did not finish") : "not started"}`,
    );
    if (repair.failure) lines.push(`- Repair failed: ${repair.failure}`);
    if (repair.changed.length > 0) {
      lines.push(`- Layer changes (${repair.changed.length} files):`);
      for (const file of repair.changed) lines.push(`  - ${file}`);
      lines.push(
        `- Privacy layer: ${repair.privacy.length === 0 ? "untouched" : repair.privacy.join("; ")}`,
      );
    }
    if (repair.heldBranch)
      lines.push(
        `- Held repair: local branch \`${repair.heldBranch}\`. Read it with \`git log -p ${repair.heldBranch}\`; ship it with \`git push origin ${repair.heldBranch}:main\`.`,
      );
    if (repair.agent?.output.trim())
      lines.push("", "agent output (last lines):", "", "```", tail(repair.agent.output), "```");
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
  yield* writeAtomic(file, existing + "\n" + renderReport(report));
  return file;
});

const SyncLock = Schema.Struct({ pid: Schema.Number, startedAt: Schema.String });
export type SyncLock = typeof SyncLock.Type;
const SyncLockJson = Schema.fromJsonString(SyncLock);
const decodeLock = Schema.decodeEffect(SyncLockJson);
const encodeLock = Schema.encodeEffect(SyncLockJson);

// No run lasts a whole sync interval; an older lock's PID may since belong to another process.
const LOCK_MAX_AGE_MS = 8 * 60 * 60 * 1000;

/** Signal 0 sends nothing; it only asks whether the process exists. */
const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
};

/**
 * Takes `<stateDir>/sync.lock` for this process, or returns the live sync that holds it. A lock
 * whose process is gone, or that is older than a sync interval, is taken over. The lock is linked into place whole, so a reader never
 * sees it half-written.
 */
export const acquireLock = Effect.fn("sync.acquireLock")(function* (
  stateDir: string,
  startedAt: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(stateDir, "sync.lock");
  const mine: SyncLock = { pid: process.pid, startedAt };
  yield* fs.makeDirectory(stateDir, { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  yield* fs.writeFileString(temp, yield* encodeLock(mine));
  const taken = yield* Effect.gen(function* () {
    for (let attempt = 0; attempt < 3; attempt++) {
      const linked = yield* fs.link(temp, file).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (linked) return { file, lock: mine };
      const holder = yield* fs.readFileString(file).pipe(Effect.flatMap(decodeLock), Effect.option);
      if (
        Option.isSome(holder) &&
        isAlive(holder.value.pid) &&
        Date.parse(startedAt) - Date.parse(holder.value.startedAt) < LOCK_MAX_AGE_MS
      )
        return { running: holder.value };
      yield* fs.remove(file, { force: true });
    }
    return yield* new LayerError({ message: `Could not take the sync lock at ${file}` });
  }).pipe(Effect.ensuring(fs.remove(temp, { force: true }).pipe(Effect.ignore)));
  return taken;
});

/** Removes the lock if it is still this run's. */
const releaseLock = Effect.fn("sync.releaseLock")(function* (file: string, lock: SyncLock) {
  const fs = yield* FileSystem.FileSystem;
  const holder = yield* fs.readFileString(file).pipe(Effect.flatMap(decodeLock), Effect.option);
  if (
    Option.isSome(holder) &&
    holder.value.pid === lock.pid &&
    holder.value.startedAt === lock.startedAt
  )
    yield* fs.remove(file).pipe(Effect.ignore);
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
  const designFile =
    options.designFile ??
    path.join(
      yield* Config.String("HOME"),
      "dev-journal/orbicient-code/active/t3-strip-out/THIN-LAYER-DESIGN.md",
    );
  const timeouts: Timeouts = { ...DEFAULT_TIMEOUTS, ...options.timeouts };
  const time = DateTime.formatIso(yield* DateTime.now);

  const report: SyncReport = {
    mode: options.mode,
    time,
    result: { status: "failed", t3Commit: "", holds: [] },
    incoming: [],
    checks: [],
    holds: [],
  };
  const taken = yield* acquireLock(stateDir, time);
  if ("running" in taken) {
    report.running = taken.running;
    report.result.status = "skipped";
    const reportPath = yield* writeReport(reportDir, report);
    const skipped: SyncResult = { ...report.result, reportPath };
    return skipped;
  }
  const sync = Effect.scoped(
    Effect.gen(function* () {
      const sources = yield* fetchSources(repo, remotes).pipe(withTimeout("fetch", timeouts.fetch));
      report.sources = sources;
      report.result.t3Commit = sources.t3Commit;
      report.incoming = yield* incomingCommits(repo, sources);
      const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-sync-" });
      const layerDir = yield* extractLayer(repo, sources.previous, scratch);

      type Attempt = {
        candidate: CandidateCommit;
        checks: ReadonlyArray<CheckResult>;
        holds: ReadonlyArray<HoldReason>;
      };
      /** Builds the candidate from `layer` and checks it on its own checkout. */
      const attempt = Effect.fn("sync.attempt")(function* (layer: string) {
        const candidate = yield* buildCandidateCommit(
          repo,
          sources,
          layer,
          options.generateCatalogs,
        ).pipe(withTimeout("build", timeouts.build));
        const removals: HoldReason[] =
          candidate.unmatched.length > 0
            ? [{ hold: "removal-unmatched", reason: candidate.unmatched.join(", ") }]
            : [];
        if (candidate.failedPatch || !candidate.commit) {
          const patch = candidate.failedPatch;
          const unbuilt: Attempt = {
            candidate,
            checks: [],
            holds: [
              {
                hold: "patch-unrepaired",
                reason: patch ? `${patch.name} ${patch.result}` : "the candidate was not built",
              },
              ...removals,
            ],
          };
          return unbuilt;
        }
        const checked = yield* withWorktree(
          repo,
          candidate.commit,
          (tree) =>
            Effect.gen(function* () {
              const quick = yield* runQuickChecks(
                repo,
                tree,
                layer,
                sources.previous,
                exec,
                timeouts,
              );
              if (
                options.mode !== "full" ||
                removals.length > 0 ||
                statusOf(quick.holds, quick.checks) !== "shipped"
              )
                return quick;
              const t3Failures = yield* t3Baseline(
                repo,
                sources.t3Commit,
                layer,
                stateDir,
                exec,
                timeouts,
              );
              const baseline = [
                ...(yield* brandBaseline(layer, t3Failures)),
                ...(yield* machineBaseline(layer)),
              ];
              const full = yield* runFullTests(tree, baseline, exec, timeouts["full suite"]);
              return { checks: [...quick.checks, full.check], holds: full.holds };
            }),
          { linkDependencies: false },
        );
        const result: Attempt = {
          candidate,
          checks: checked.checks,
          holds: [...removals, ...checked.holds],
        };
        return result;
      });

      const first = yield* attempt(layerDir);
      let outcome = first;
      report.candidate = first.candidate;
      report.checks = first.checks;
      report.holds = first.holds;
      const failedChecks = first.checks.filter((check) => !check.ok);
      const failedPatch = first.candidate.failedPatch;
      // One repair per run, and only for what an agent may fix: holds always wait for the owner.
      const ownerHolds = first.holds.filter((hold) => hold.hold !== "patch-unrepaired");
      if (ownerHolds.length === 0 && (failedPatch || failedChecks.length > 0)) {
        const unrepaired: Hold = failedPatch ? "patch-unrepaired" : "checks-unrepaired";
        const trigger = failedPatch
          ? `patch ${failedPatch.name} ${failedPatch.result}`
          : `checks failed: ${failedChecks.map((check) => check.name).join(", ")}`;
        const lookup = yield* exec(repo, AGENT_LOOKUP, { timeout: "1 minute" });
        if (!lookup.ok) {
          report.repair = {
            trigger,
            before: first.checks,
            failure: AGENT_UNAVAILABLE,
            changed: [],
            privacy: [],
          };
          report.holds = [{ hold: unrepaired, reason: `${trigger}: ${AGENT_UNAVAILABLE}` }];
          return;
        }
        const stamp = time.slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
        const context: RepairContext = {
          repo,
          sources,
          layerDir,
          scratch,
          exec,
          timeout: timeouts.repair,
          design: yield* stageDesign(designFile, scratch),
          repairable: (yield* readLayerManifest(layerDir)).repairable,
        };
        const repaired = failedPatch
          ? yield* repairPatch(context, failedPatch)
          : yield* repairChecks(context, {
              commit: first.candidate.commit!,
              failed: failedChecks,
              incoming: report.incoming,
              newPatch: `0900-sync-repair-${stamp}.patch`,
              ...(options.generateCatalogs ? { generateCatalogs: options.generateCatalogs } : {}),
            });
        const repair: RepairReport = {
          trigger,
          before: first.checks,
          ...(repaired.agent ? { agent: repaired.agent } : {}),
          changed: [],
          privacy: [],
        };
        report.repair = repair;
        const compared = repaired.layerDir
          ? yield* compareLayers(layerDir, repaired.layerDir)
          : undefined;
        const failure =
          repaired.failure ??
          (compared?.changed.length === 0
            ? "the agent's edits changed nothing in the layer"
            : compared && compared.dropped.length > 0
              ? `the agent's edits dropped ${compared.dropped.join(", ")} from the layer`
              : "");
        if (!repaired.layerDir || !compared || failure) {
          repair.failure = failure;
          report.holds = [{ hold: unrepaired, reason: `${repair.trigger}: ${failure}` }];
          return;
        }
        repair.changed = compared.changed;
        repair.privacy = compared.privacy;
        outcome = yield* attempt(repaired.layerDir);
        report.candidate = outcome.candidate;
        report.checks = outcome.checks;
        const stillFailing = outcome.checks.filter((check) => !check.ok);
        report.holds = [
          ...outcome.holds,
          ...(outcome.holds.length === 0 && stillFailing.length > 0
            ? [
                {
                  hold: "checks-unrepaired" as const,
                  reason: `still failing after the repair: ${stillFailing.map((check) => check.name).join(", ")}`,
                },
              ]
            : []),
          ...compared.privacy.map((reason) => ({ hold: "privacy-repair" as const, reason })),
        ];
        const held = outcome.candidate.commit;
        if (report.holds.length > 0 && held && !outcome.candidate.unchanged) {
          // The commit in the name keeps two held repairs from the same second apart; a branch the
          // owner has since moved is left alone.
          for (const branch of [12, 40].map(
            (length) => `orbicient/held-repair-${stamp}-${held.slice(0, length)}`,
          )) {
            const existing = yield* git(repo, [
              "rev-parse",
              "--verify",
              "-q",
              `refs/heads/${branch}`,
            ]);
            if (existing.exit === 0 && existing.stdout.trim() !== held) continue;
            if (existing.exit !== 0) yield* gitOk(repo, ["branch", branch, held]);
            repair.heldBranch = branch;
            report.result.heldRepair = branch;
            break;
          }
        }
      }
      const commit = outcome.candidate.commit;
      if (!commit || statusOf(report.holds, report.checks) !== "shipped") return;
      if (!outcome.candidate.unchanged)
        yield* pushSync(repo, commit, remotes.originRemote, remotes.branch).pipe(
          withTimeout("push", timeouts.push),
        );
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
  return yield* Effect.gen(function* () {
    yield* sync;
    report.result.holds = [...new Set(report.holds.map((hold) => hold.hold))];
    report.result.status = report.error ? "failed" : statusOf(report.holds, report.checks);
    const reportPath = yield* writeReport(reportDir, report);
    const result: SyncResult = { ...report.result, reportPath };
    return result;
  }).pipe(Effect.ensuring(releaseLock(taken.file, taken.lock)));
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
              (result.orbicientCommit ? `, commit: ${result.orbicientCommit}` : "") +
              (result.holds.length > 0 ? `, holds: ${result.holds.join(", ")}` : "") +
              (result.heldRepair ? `\nheld repair: ${result.heldRepair}` : "") +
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
