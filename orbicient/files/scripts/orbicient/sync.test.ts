import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { generateCatalogsStandIn, layerFixture } from "./layerFixture.ts";
import {
  type CommandResult,
  type Exec,
  compareLayers,
  execCommand,
  failingTests,
  runSync,
} from "./sync.ts";
import { verifyLayer } from "./verifyLayer.ts";

type Call = {
  dir: string;
  command: ReadonlyArray<string>;
  env?: Record<string, string>;
  /** Whether the tree's node_modules was a link to another checkout's when the command ran. */
  linked: boolean;
};

/** How the sync looks for the repair agent's command on its PATH. */
const LAYER_CHECK = "vp exec effect-tsgo vp check --no-fmt --no-error-on-unmatched-pattern ";
const TYPE_CHECK = LAYER_CHECK + "--no-lint ";
const AGENT_LOOKUP = "/bin/sh -c command -v claude";

/**
 * What `vp run -r test` prints for one package whose vitest run fails `names`: `file > title` for
 * a failed test, a bare file for a test file that failed to load.
 */
const suiteOutput = (names: ReadonlyArray<string>): CommandResult => {
  if (names.length === 0)
    return { ok: true, output: " Test Files  1 passed (1)\n      Tests  3 passed (3)\n" };
  const tests = names.filter((name) => name.includes(" > "));
  const files = new Set(names.map((name) => name.split(" > ")[0]));
  return {
    ok: false,
    output: [
      ...names.map((name) =>
        name.includes(" > ") ? ` FAIL  ${name}` : ` FAIL  ${name} [ ${name} ]`,
      ),
      ` Test Files  ${files.size} failed (${files.size})`,
      `      Tests  ${tests.length > 0 ? `${tests.length} failed | 3 passed (${tests.length + 3})` : "no tests"}`,
      "",
      "---",
      "vp run: 0/1 successful. (Run `vp run --last-details` for full details)",
    ].join("\n"),
  };
};

type FakeAgent = (
  dir: string,
) => Effect.Effect<CommandResult, never, FileSystem.FileSystem | Path.Path>;

/** The repair agent that changes nothing. */
const idleAgent: FakeAgent = () => Effect.succeed({ ok: true, output: "" });

/** A repair agent that writes `files` into its checkout, as an agent's edits would. */
const editingAgent =
  (files: Record<string, string>, seen: Array<Record<string, string>> = []): FakeAgent =>
  (dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const before: Record<string, string> = {};
      for (const [file, body] of Object.entries(files)) {
        const target = path.join(dir, file);
        before[file] = yield* fs.readFileString(target).pipe(Effect.orElseSucceed(() => ""));
        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        yield* fs.writeFileString(target, body);
      }
      seen.push(before);
      return { ok: true, output: "repaired" };
    }).pipe(Effect.orDie);

/**
 * Stands in for the commands the sync runs, the agent included. The guard flags src/tracker.ts
 * (address) and posthog in src/b.ts (telemetry); typecheck fails on src/broken.ts or a file
 * src/api.ts lists that lacks "uses api"; the suite prints `suite`'s output.
 */
const fakeExec = (
  calls: Call[],
  suite: (layered: boolean) => CommandResult = () => suiteOutput([]),
  agent: FakeAgent = idleAgent,
  { agentOnPath = true }: { agentOnPath?: boolean } = {},
): Exec =>
  Effect.fn("fakeExec")(function* (dir, command, options) {
    const fs = yield* FileSystem.FileSystem;
    const linked = yield* fs.readLink(dir + "/node_modules").pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    calls.push({ dir, command, ...(options?.env ? { env: options.env } : {}), linked });
    const line = command.join(" ");
    if (line === AGENT_LOOKUP)
      return agentOnPath
        ? { ok: true, output: "/usr/local/bin/claude\n" }
        : { ok: false, output: "" };
    if (command[0] === "claude") return yield* agent(dir).pipe(Effect.provide(Path.layer));
    if (line.startsWith(TYPE_CHECK)) {
      const broken = yield* fs
        .exists(dir + "/src/broken.ts")
        .pipe(Effect.orElseSucceed(() => false));
      if (broken) return { ok: false, output: "src/broken.ts(1,1): error TS1005: ';' expected." };
      const api = yield* fs
        .readFileString(dir + "/src/api.ts")
        .pipe(Effect.orElseSucceed(() => ""));
      for (const file of api.split("\n").filter(Boolean)) {
        const body = yield* fs
          .readFileString(dir + "/" + file)
          .pipe(Effect.orElseSucceed(() => ""));
        if (!body.includes("uses api"))
          return { ok: false, output: `${file}(1,1): error TS2305: the new api is not used.` };
      }
      return { ok: true, output: "" };
    }
    if (line.includes("forbidden-patterns-check")) {
      const tracker = yield* fs
        .exists(dir + "/src/tracker.ts")
        .pipe(Effect.orElseSucceed(() => false));
      const b = yield* fs.readFileString(dir + "/src/b.ts").pipe(Effect.orElseSucceed(() => ""));
      if (b.includes("posthog"))
        return {
          ok: false,
          output:
            "\ntelemetry (1) — sends usage or crash data off the machine\n" +
            "  src/b.ts:4  [PostHog product analytics]  posthog.capture('sync')\n" +
            "\nnew-address (0) — reaches an outside address nobody approved\n" +
            "\n1 forbidden hits in 1 files (4 files scanned).",
        };
      return tracker
        ? {
            ok: false,
            output:
              "\nnew-address (1) — reaches an outside address nobody approved\n" +
              "  src/tracker.ts:1  [tracker.example is not in orbicient/allowed-addresses.json]  fetch('https://tracker.example')\n" +
              "\ndependency (0) — adds a denied or unapproved library\n\n1 forbidden hits in 1 files (4 files scanned).",
          }
        : { ok: true, output: "\n0 forbidden hits in 0 files (4 files scanned)." };
    }
    if (line === "vp run -r test") {
      const layered = yield* fs
        .exists(dir + "/orbicient/layer.json")
        .pipe(Effect.orElseSucceed(() => false));
      return suite(layered);
    }
    return { ok: true, output: "" };
  });

const REAL_HOME = process.env.HOME;

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const failingIn =
  (t3: ReadonlyArray<string>, layered: ReadonlyArray<string>) => (isLayered: boolean) =>
    suiteOutput(isLayered ? layered : t3);

/**
 * The sample layered repository with a bare `origin` holding its main and a bare `upstream` whose
 * main is its T3 history, both added as remotes. `t3Commit` adds a T3 commit to upstream's main.
 */
const syncFixture = Effect.fn("syncFixture")(function* () {
  const path = yield* Path.Path;
  const t = yield* layerFixture();
  const { dir, t3, layered } = yield* t.sample();
  const origin = path.join(t.root, "origin.git");
  const upstream = path.join(t.root, "upstream.git");
  const t3Work = path.join(t.root, "t3-work");
  yield* t.git(t.root, "init", "-q", "--bare", "-b", "main", origin);
  yield* t.git(t.root, "init", "-q", "--bare", "-b", "main", upstream);
  yield* t.git(dir, "push", "-q", origin, "main:main");
  yield* t.git(dir, "push", "-q", upstream, "t3:main");
  yield* t.git(dir, "remote", "add", "origin", origin);
  yield* t.git(dir, "remote", "add", "upstream", upstream);
  yield* t.git(dir, "config", "user.name", "Sync");
  yield* t.git(dir, "config", "user.email", "sync@example.invalid");
  yield* t.git(dir, "config", "commit.gpgSign", "false");
  yield* t.git(t.root, "clone", "-q", upstream, t3Work);

  const t3Commit = Effect.fn("syncFixture.t3Commit")(function* (files: Record<string, string>) {
    for (const [file, body] of Object.entries(files)) yield* t.write(t3Work, file, body);
    yield* t.git(t3Work, "add", "-A");
    yield* t.git(t3Work, "commit", "-q", "-m", "T3 moves on");
    yield* t.git(t3Work, "push", "-q", "origin", "HEAD:main");
    return yield* t.git(t3Work, "rev-parse", "HEAD");
  });
  const originMain = () => t.git(origin, "rev-parse", "main");
  /** Commits `files` on main after the sync, as the owner would, and pushes it to origin. */
  const layerCommit = Effect.fn("syncFixture.layerCommit")(function* (
    files: Record<string, string>,
  ) {
    for (const [file, body] of Object.entries(files)) yield* t.write(dir, file, body);
    yield* t.git(dir, "add", "-A");
    yield* t.git(dir, "commit", "-q", "-m", "layer change");
    yield* t.git(dir, "push", "-q", "origin", "main:main");
    return yield* t.git(dir, "rev-parse", "HEAD");
  });
  const reportDir = path.join(t.root, "reports");
  const stateDir = path.join(t.root, "state");
  const designFile = path.join(t.root, "design.md");
  yield* t.write(t.root, "design.md", "# Design\n\nPrivacy repairs wait for the owner.\n");
  const options = (mode: "quick" | "full") => ({
    mode,
    repo: dir,
    reportDir,
    stateDir,
    designFile,
    generateCatalogs: generateCatalogsStandIn,
  });
  /** The local branches holding repairs the sync kept back. */
  const heldRepairs = () =>
    t
      .git(dir, "branch", "--list", "--format=%(refname:short)", "orbicient/held-repair-*")
      .pipe(Effect.map((out) => out.split("\n").filter(Boolean)));
  return {
    t,
    dir,
    t3,
    layered,
    origin,
    t3Commit,
    originMain,
    layerCommit,
    reportDir,
    stateDir,
    designFile,
    options,
    heldRepairs,
  };
});

/** Commits a patch named `name` at the end of the series that turns src/other.ts into "other, patched". */
const addPatch = Effect.fn("addPatch")(function* (
  f: Effect.Success<ReturnType<typeof syncFixture>>,
  name: string,
) {
  return yield* f.layerCommit({
    ["orbicient/patches/" + name]: yield* f.t.patch({
      "src/other.ts": ["other\n", "other, patched\n"],
    }),
    "orbicient/patches/series": `0001-first.patch\n0002-second.patch\n${name}\n`,
    "src/other.ts": "other, patched\n",
  });
});

it.layer(NodeServices.layer)("sync", (it) => {
  it.effect("a clean sync commits with two parents and labels quick-checked", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* syncFixture();
      const t3Next = yield* f.t3Commit({ "src/new.ts": "new in T3\n" });
      const calls: Call[] = [];

      const result = yield* runSync({
        mode: "quick",
        repo: f.dir,
        reportDir: f.reportDir,
        stateDir: f.stateDir,
        exec: fakeExec(calls),
        generateCatalogs: generateCatalogsStandIn,
      });

      expect(result).toMatchObject({
        status: "shipped",
        t3Commit: t3Next,
        label: "quick-checked",
        holds: [],
      });
      const shipped = result.orbicientCommit!;
      expect(yield* f.originMain()).toBe(shipped);
      expect(yield* f.t.git(f.dir, "rev-list", "--parents", "-n", "1", shipped)).toBe(
        `${shipped} ${f.layered} ${t3Next}`,
      );
      expect(
        yield* f.t.git(f.dir, "log", "-1", "--format=%(trailers:key=Orbicient-T3-Base)", shipped),
      ).toBe(`Orbicient-T3-Base: ${t3Next}`);
      const verified = yield* verifyLayer(shipped, {
        repo: f.dir,
        generateCatalogs: generateCatalogsStandIn,
      });
      expect(verified).toMatchObject({ layered: true, equal: true, t3Parent: t3Next });
      expect(yield* f.t.git(f.dir, "show", `${shipped}:src/new.ts`)).toBe("new in T3");

      const commands = calls.map((call) => call.command.join(" "));
      // The guard reads the candidate before any install; only it borrows the sync checkout's
      // installed dependencies, and the install never writes through that link.
      expect(commands).toEqual([
        `node scripts/forbidden-patterns-check.ts --packages-since ${f.layered}`,
        "vp i --frozen-lockfile",
        expect.stringContaining(TYPE_CHECK),
        expect.stringMatching(/^vp exec effect-tsgo vp check .*pattern (?!.*--no-lint)/),
        "vp run i18n:check",
        "vp run icons:check",
      ]);
      expect(calls.map((call) => call.linked)).toEqual([true, false, false, false, false, false]);
      expect(result.reportPath.startsWith(f.reportDir)).toBe(true);
      const report = yield* fs.readFileString(result.reportPath);
      expect(report).toContain("shipped (quick-checked)");
      expect(report).toContain("T3 moves on");
      expect(report).toContain("src/old.ts");
      expect(yield* f.t.worktrees(f.dir)).toBe(1);
    }),
  );

  it.effect("a new address holds the sync and keeps the last good commit", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* syncFixture();
      const t3Next = yield* f.t3Commit({ "src/tracker.ts": "fetch('https://tracker.example')\n" });

      const result = yield* runSync({
        mode: "quick",
        repo: f.dir,
        reportDir: f.reportDir,
        stateDir: f.stateDir,
        exec: fakeExec([]),
        generateCatalogs: generateCatalogsStandIn,
      });

      expect(result).toMatchObject({ status: "held", t3Commit: t3Next, holds: ["new-address"] });
      expect(result.orbicientCommit).toBeUndefined();
      expect(yield* f.originMain()).toBe(f.layered);
      const report = yield* fs.readFileString(result.reportPath);
      expect(report).toContain("held");
      expect(report).toContain("new-address");
      expect(report).toContain("tracker.example");
    }),
  );

  it.effect("a hold the guard raises skips the install and every later check", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/tracker.ts": "fetch('https://tracker.example')\n" });
      const calls: Call[] = [];

      const result = yield* runSync({ ...f.options("quick"), exec: fakeExec(calls) });

      expect(result).toMatchObject({ status: "held", holds: ["new-address"] });
      expect(calls.map((call) => call.command.join(" "))).toEqual([
        `node scripts/forbidden-patterns-check.ts --packages-since ${f.layered}`,
      ]);
    }),
  );

  it.effect("a privacy guard hit in a file a repairable patch writes holds without the agent", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* syncFixture();
      // 0001-first.patch is repairable and writes src/b.ts; T3 adds telemetry below its hunk.
      yield* f.t3Commit({ "src/b.ts": "b1\nb2\nb3\nposthog.capture('sync')\n" });
      const calls: Call[] = [];

      const result = yield* runSync({ ...f.options("quick"), exec: fakeExec(calls) });

      expect(result).toMatchObject({ status: "held", holds: ["privacy-guard"] });
      expect(yield* f.originMain()).toBe(f.layered);
      const commands = calls.map((call) => call.command.join(" "));
      expect(commands.filter((command) => command.startsWith("claude "))).toEqual([]);
      expect(commands).not.toContain(AGENT_LOOKUP);
      expect(commands).not.toContain("vp i --frozen-lockfile");
      const report = yield* fs.readFileString(result.reportPath);
      expect(report).toContain(
        "- privacy-guard: telemetry: src/b.ts:4  [PostHog product analytics]",
      );
      expect(yield* f.heldRepairs()).toEqual([]);
    }),
  );

  it.effect("a guard that fails without a report holds without the agent", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/new.ts": "new in T3\n" });
      const calls: Call[] = [];
      const inner = fakeExec(calls);
      const exec: Exec = (dir, command, options) =>
        command.join(" ").includes("forbidden-patterns-check")
          ? Effect.succeed({
              ok: false,
              output:
                "file:///x/node_modules/effect/dist/Schema.js:12\n" +
                "TypeError: Schema.fromJsonString is not a function\n" +
                "    at file:///x/scripts/forbidden-patterns-check.ts:2044:52\n",
            })
          : inner(dir, command, options);

      const result = yield* runSync({ ...f.options("quick"), exec });

      expect(result).toMatchObject({ status: "held", holds: ["privacy-guard"] });
      expect(yield* f.originMain()).toBe(f.layered);
      const commands = calls.map((call) => call.command.join(" "));
      expect(commands).not.toContain(AGENT_LOOKUP);
      expect(commands.filter((command) => command.startsWith("claude "))).toEqual([]);
      expect(commands).not.toContain("vp i --frozen-lockfile");
      const report = yield* fs.readFileString(result.reportPath);
      expect(report).toContain("- privacy-guard: the guard gave no report");
      expect(report).toContain("TypeError: Schema.fromJsonString is not a function");
      expect(yield* f.heldRepairs()).toEqual([]);
    }),
  );

  it.effect("a removal that matches nothing in T3's tree holds the sync", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* syncFixture();
      const manifest = JSON.parse(yield* fs.readFileString(f.dir + "/orbicient/layer.json"));
      const previous = yield* f.layerCommit({
        "orbicient/layer.json": JSON.stringify({
          ...manifest,
          removePaths: [...manifest.removePaths, "src/moved-away/**"],
        }),
      });
      yield* f.t3Commit({ "src/new.ts": "new in T3\n" });
      const calls: Call[] = [];

      const result = yield* runSync({ ...f.options("quick"), exec: fakeExec(calls) });

      expect(result).toMatchObject({ status: "held", holds: ["removal-unmatched"] });
      expect(yield* f.originMain()).toBe(previous);
      expect(calls.filter((call) => call.command[0] === "claude")).toEqual([]);
      const report = yield* fs.readFileString(result.reportPath);
      expect(report).toContain("- removal-unmatched: src/moved-away/**");
    }),
  );

  it.effect("a repair with no agent on the PATH says the agent is unavailable", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/b.ts": "b1\nbee\nb3\n" });
      const calls: Call[] = [];

      const result = yield* runSync({
        ...f.options("quick"),
        exec: fakeExec(calls, undefined, idleAgent, { agentOnPath: false }),
      });

      expect(result).toMatchObject({ status: "held", holds: ["patch-unrepaired"] });
      expect(calls.filter((call) => call.command[0] === "claude")).toEqual([]);
      const report = yield* fs.readFileString(result.reportPath);
      expect(report).toContain("agent unavailable");
      expect(report).not.toContain("the agent did not finish");
      expect(report).toContain("- Agent: not started");
    }),
  );

  it.effect("the repair agent's checkouts link no dependencies", () =>
    Effect.gen(function* () {
      const linkedFor =
        (seen: boolean[]): FakeAgent =>
        (dir) =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            seen.push(yield* fs.exists(dir + "/node_modules").pipe(Effect.orDie));
            return { ok: true, output: "" };
          });
      // A patch repair, then a check repair.
      const patchSeen: boolean[] = [];
      const patchFixture = yield* syncFixture();
      yield* patchFixture.t3Commit({ "src/b.ts": "b1\nbee\nb3\n" });
      yield* runSync({
        ...patchFixture.options("quick"),
        exec: fakeExec([], undefined, linkedFor(patchSeen)),
      });
      const checkSeen: boolean[] = [];
      const checkFixture = yield* syncFixture();
      yield* checkFixture.t3Commit({ "src/broken.ts": "broken(\n" });
      yield* runSync({
        ...checkFixture.options("quick"),
        exec: fakeExec([], undefined, linkedFor(checkSeen)),
      });

      expect(patchSeen).toEqual([false]);
      expect(checkSeen).toEqual([false]);
    }),
  );

  it.effect("a patch that no longer applies holds the sync", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/b.ts": "b1\nbee\nb3\n" });
      const calls: Call[] = [];

      // The agent leaves the conflict as it found it.
      const result = yield* runSync({ ...f.options("quick"), exec: fakeExec(calls) });

      expect(result).toMatchObject({ status: "held", holds: ["patch-unrepaired"] });
      expect(yield* f.originMain()).toBe(f.layered);
      expect(calls.map((call) => call.command.join(" ").split(" -p ")[0])).toEqual([
        AGENT_LOOKUP,
        "claude",
      ]);
      expect(yield* fs.readFileString(result.reportPath)).toContain("conflict markers");
      expect(yield* f.heldRepairs()).toEqual([]);
    }),
  );

  it.effect("a failed feature patch calls the repair agent and ships if checks pass", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* syncFixture();
      const t3Next = yield* f.t3Commit({ "src/b.ts": "b1\nbee\nb3\n" });
      const calls: Call[] = [];
      const seen: Array<Record<string, string>> = [];

      const result = yield* runSync({
        ...f.options("quick"),
        exec: fakeExec(calls, undefined, editingAgent({ "src/b.ts": "b1\nBEE\nb3\n" }, seen)),
      });

      // The agent found the conflict in place: the series applied up to the failing patch.
      expect(seen[0]?.["src/b.ts"]).toContain("<<<<<<<");
      expect(result).toMatchObject({
        status: "shipped",
        t3Commit: t3Next,
        label: "quick-checked",
        holds: [],
      });
      const shipped = result.orbicientCommit!;
      expect(yield* f.originMain()).toBe(shipped);
      expect(yield* f.t.git(f.dir, "rev-list", "--parents", "-n", "1", shipped)).toBe(
        `${shipped} ${f.layered} ${t3Next}`,
      );
      expect(yield* f.t.git(f.dir, "show", `${shipped}:src/b.ts`)).toBe("b1\nBEE\nb3");
      // The rest of the repaired patch and the patch after it still apply.
      expect(yield* f.t.git(f.dir, "show", `${shipped}:src/app.ts`)).toBe(
        "// Orbicient Code\none\ntwo\ntwo and a half\nTHREE",
      );
      expect(
        yield* f.t.git(f.dir, "show", `${shipped}:orbicient/patches/0001-first.patch`),
      ).toContain("+BEE");
      // The shipped layer rebuilds the shipped tree, and every check ran after the repair.
      const verified = yield* verifyLayer(shipped, {
        repo: f.dir,
        generateCatalogs: generateCatalogsStandIn,
      });
      expect(verified).toMatchObject({ layered: true, equal: true, t3Parent: t3Next });
      const commands = calls.map((call) => call.command.join(" "));
      expect(commands[0]).toBe(AGENT_LOOKUP);
      expect(commands[1]?.startsWith("claude ")).toBe(true);
      expect(commands.slice(2)).toEqual([
        `node scripts/forbidden-patterns-check.ts --packages-since ${f.layered}`,
        "vp i --frozen-lockfile",
        expect.stringContaining(TYPE_CHECK),
        expect.stringMatching(/^vp exec effect-tsgo vp check .*pattern (?!.*--no-lint)/),
        "vp run i18n:check",
        "vp run icons:check",
      ]);
      const report = yield* fs.readFileString(result.reportPath);
      expect(report).toContain("### Repair");
      expect(report).toContain("0001-first.patch");
      expect(yield* f.heldRepairs()).toEqual([]);
      expect(yield* f.t.worktrees(f.dir)).toBe(1);
    }),
  );

  it.effect("a failed privacy patch holds for the owner even when the agent repairs it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* syncFixture();
      const privacy = yield* f.t.patch({ "src/other.ts": ["other\n", "other, kept private\n"] });
      const previous = yield* f.layerCommit({
        "orbicient/patches/0100-privacy.patch": privacy,
        "orbicient/patches/series": "0001-first.patch\n0002-second.patch\n0100-privacy.patch\n",
        "src/other.ts": "other, kept private\n",
      });
      const t3Next = yield* f.t3Commit({ "src/other.ts": "other, changed by T3\n" });
      const calls: Call[] = [];

      const result = yield* runSync({
        ...f.options("quick"),
        exec: fakeExec(
          calls,
          undefined,
          editingAgent({ "src/other.ts": "other, changed by T3, kept private\n" }),
        ),
      });

      expect(result).toMatchObject({ status: "held", holds: ["privacy-repair"] });
      expect(result.orbicientCommit).toBeUndefined();
      expect(yield* f.originMain()).toBe(previous);
      // Every check passed on the repaired candidate; only the privacy layer holds it.
      expect(calls.map((call) => call.command.join(" "))).toContainEqual(
        expect.stringContaining(TYPE_CHECK),
      );
      // The proposed repair is kept on a local branch the report names.
      const branches = yield* f.heldRepairs();
      expect(branches).toHaveLength(1);
      expect(result.heldRepair).toBe(branches[0]);
      const held = yield* f.t.git(f.dir, "rev-parse", branches[0]!);
      expect(yield* f.t.git(f.dir, "rev-list", "--parents", "-n", "1", held)).toBe(
        `${held} ${previous} ${t3Next}`,
      );
      expect(yield* f.t.git(f.dir, "show", `${held}:src/other.ts`)).toBe(
        "other, changed by T3, kept private",
      );
      const report = yield* fs.readFileString(result.reportPath);
      expect(report).toContain("privacy-repair");
      expect(report).toContain("0100-privacy.patch");
      expect(report).toContain(branches[0]!);
      expect(yield* f.t.worktrees(f.dir)).toBe(1);
    }),
  );

  it.effect("the agent is started with Opus 5.5 at medium effort", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/b.ts": "b1\nbee\nb3\n" });
      const calls: Call[] = [];

      yield* runSync({
        ...f.options("quick"),
        exec: fakeExec(calls, undefined, editingAgent({ "src/b.ts": "b1\nBEE\nb3\n" })),
      });

      const agents = calls.filter((call) => call.command[0] === "claude");
      expect(agents).toHaveLength(1);
      const [agent] = agents;
      const args = agent!.command;
      const flag = (name: string) => args[args.indexOf(name) + 1];
      const prompt = args[2]!;
      expect(args.slice(0, 2)).toEqual(["claude", "-p"]);
      expect(flag("--model")).toBe("claude-opus-5-5");
      expect(flag("--effort")).toBe("medium");
      expect(flag("--permission-mode")).toBe("dontAsk");
      expect(args).toContain("--restricted");
      expect(args).not.toContain("--dangerously-skip-permissions");
      expect(args).not.toContain("--allow-dangerously-skip-permissions");
      expect(args.join(" ")).not.toContain("bypassPermissions");
      // File tools only: no command execution and no MCP servers.
      expect(flag("--tools")).toBe("Read,Edit,Write,Glob,Grep");
      expect(flag("--allowedTools")).toBe("Read,Edit,Write,Glob,Grep");
      expect(args.filter((arg) => /bash/i.test(arg) && arg !== prompt)).toEqual([]);
      expect(args).toContain("--strict-mcp-config");
      expect(args).not.toContain("--mcp-config");
      expect(args.filter((arg) => arg.includes("mcp__"))).toEqual([]);
      expect(flag("--disallowedTools")).toContain("Read(~/.orbicient/**)");
      expect(flag("--disallowedTools")).toContain("Read(~/.t3/**)");
      // It ran in a throwaway checkout, never the owner's, and that checkout is gone.
      expect(agent!.dir).not.toBe(f.dir);
      expect(yield* fs.exists(agent!.dir)).toBe(false);
      expect(yield* f.t.worktrees(f.dir)).toBe(1);
      // The fixed prompt: the failing patch, the T3 change, the design and the Global Constraints.
      expect(prompt).toContain("0001-first.patch");
      expect(prompt).toContain("+B2");
      expect(prompt).toContain("T3 moves on");
      expect(prompt).toContain("+bee");
      expect(prompt).toContain("## Global Constraints");
      expect(prompt).toContain("`0302-*`");
      expect(prompt).toContain("`src/guard.ts`");
      expect(prompt).toContain("cannot run commands");
      const design = flag("--add-dir")!;
      expect(prompt).toContain(design);
    }),
  );

  it.effect("a repair whose rebuilt candidate still fails holds the sync", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/broken.ts": "broken(\n" });
      const calls: Call[] = [];

      // The agent edits an own file but leaves the broken T3 file as it is.
      const result = yield* runSync({
        ...f.options("quick"),
        exec: fakeExec(calls, undefined, editingAgent({ "src/guard.ts": "guard, tried\n" })),
      });

      expect(result).toMatchObject({ status: "held", holds: ["checks-unrepaired"] });
      expect(result.orbicientCommit).toBeUndefined();
      expect(yield* f.originMain()).toBe(f.layered);
      const commands = calls.map((call) => call.command.join(" "));
      expect(commands.filter((command) => command.startsWith(TYPE_CHECK))).toHaveLength(2);
      expect(commands.filter((command) => command.startsWith("claude "))).toHaveLength(1);
      // The edit went back into the layer as an own file, and the rebuilt candidate is kept.
      const [branch] = yield* f.heldRepairs();
      expect(result.heldRepair).toBe(branch);
      expect(yield* f.t.git(f.dir, "show", `${branch}:orbicient/files/src/guard.ts`)).toBe(
        "guard, tried",
      );
      const report = yield* fs.readFileString(result.reportPath);
      expect(report).toContain("checks-unrepaired");
      expect(report).toContain("- typecheck: FAIL");
      expect(yield* f.t.worktrees(f.dir)).toBe(1);
    }),
  );

  it.effect("a repair that rewrites 0201 is held", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      const privacy = yield* f.t.patch({ "src/other.ts": ["other\n", "other, kept private\n"] });
      const previous = yield* f.layerCommit({
        "orbicient/patches/0201-no-t3-profile-reads.patch": privacy,
        "orbicient/patches/series":
          "0001-first.patch\n0002-second.patch\n0201-no-t3-profile-reads.patch\n",
        "src/other.ts": "other, kept private\n",
      });
      yield* f.t3Commit({ "src/other.ts": "other, changed by T3\n" });

      const result = yield* runSync({
        ...f.options("quick"),
        exec: fakeExec(
          [],
          undefined,
          editingAgent({ "src/other.ts": "other, changed by T3, kept private\n" }),
        ),
      });

      expect(result).toMatchObject({ status: "held", holds: ["privacy-repair"] });
      expect(yield* f.originMain()).toBe(previous);
      const report = yield* (yield* FileSystem.FileSystem).readFileString(result.reportPath);
      expect(report).toContain("0201-no-t3-profile-reads.patch");
      expect(yield* f.heldRepairs()).toHaveLength(1);
    }),
  );

  it.effect("a successful check repair ships", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      const t3Next = yield* f.t3Commit({ "src/api.ts": "src/guard.ts\n" });
      const calls: Call[] = [];

      const result = yield* runSync({
        ...f.options("quick"),
        exec: fakeExec(calls, undefined, editingAgent({ "src/guard.ts": "guard\nuses api\n" })),
      });

      expect(result).toMatchObject({ status: "shipped", t3Commit: t3Next, holds: [] });
      const shipped = result.orbicientCommit!;
      expect(yield* f.originMain()).toBe(shipped);
      expect(yield* f.t.git(f.dir, "show", `${shipped}:orbicient/files/src/guard.ts`)).toBe(
        "guard\nuses api",
      );
      const commands = calls.map((call) => call.command.join(" "));
      expect(commands.filter((command) => command.startsWith(TYPE_CHECK))).toHaveLength(2);
      expect(yield* f.heldRepairs()).toEqual([]);
      expect(yield* f.t.worktrees(f.dir)).toBe(1);
    }),
  );

  it.effect("a repair that edits a feature own file and its patch ships", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/api.ts": "src/guard.ts\nsrc/b.ts\n" });

      const result = yield* runSync({
        ...f.options("quick"),
        exec: fakeExec(
          [],
          undefined,
          editingAgent({
            "src/guard.ts": "guard\nuses api\n",
            "src/b.ts": "b1\nB2\nb3\nuses api\n",
          }),
        ),
      });

      expect(result).toMatchObject({ status: "shipped", holds: [] });
      const shipped = result.orbicientCommit!;
      expect(yield* f.originMain()).toBe(shipped);
      expect(yield* f.t.git(f.dir, "show", `${shipped}:src/b.ts`)).toBe("b1\nB2\nb3\nuses api");
      expect(
        yield* f.t.git(f.dir, "show", `${shipped}:orbicient/patches/0001-first.patch`),
      ).toContain("+uses api");
      expect(yield* f.t.git(f.dir, "show", `${shipped}:orbicient/patches/series`)).toBe(
        "0001-first.patch\n0002-second.patch",
      );
    }),
  );

  it.effect("a repair that adds an allowed address is held", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/api.ts": "src/guard.ts\n" });

      // The checks pass after the repair; only the address list holds it.
      const result = yield* runSync({
        ...f.options("quick"),
        exec: fakeExec(
          [],
          undefined,
          editingAgent({
            "src/guard.ts": "guard\nuses api\n",
            "orbicient/allowed-addresses.json": '["tracker.example"]\n',
          }),
        ),
      });

      expect(result).toMatchObject({ status: "held", holds: ["privacy-repair"] });
      expect(yield* f.originMain()).toBe(f.layered);
      const report = yield* (yield* FileSystem.FileSystem).readFileString(result.reportPath);
      expect(report).toContain("orbicient/allowed-addresses.json");
      expect(yield* f.heldRepairs()).toHaveLength(1);
    }),
  );

  it.effect("a repair that edits the guard is held", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      const previous = yield* f.layerCommit({
        "orbicient/files/scripts/forbidden-patterns-check.ts": "guard rules\n",
        "scripts/forbidden-patterns-check.ts": "guard rules\n",
      });
      yield* f.t3Commit({ "src/api.ts": "src/guard.ts\n" });

      const result = yield* runSync({
        ...f.options("quick"),
        exec: fakeExec(
          [],
          undefined,
          editingAgent({
            "src/guard.ts": "guard\nuses api\n",
            "scripts/forbidden-patterns-check.ts": "guard rules, one allowance more\n",
          }),
        ),
      });

      expect(result).toMatchObject({ status: "held", holds: ["privacy-repair"] });
      expect(yield* f.originMain()).toBe(previous);
      const report = yield* (yield* FileSystem.FileSystem).readFileString(result.reportPath);
      expect(report).toContain("orbicient/files/scripts/forbidden-patterns-check.ts");
    }),
  );

  it.effect("a repair that changes the removed paths is held", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/api.ts": "src/guard.ts\n" });
      const manifest = JSON.parse(
        yield* (yield* FileSystem.FileSystem).readFileString(f.dir + "/orbicient/layer.json"),
      );

      const result = yield* runSync({
        ...f.options("quick"),
        exec: fakeExec(
          [],
          undefined,
          editingAgent({
            "src/guard.ts": "guard\nuses api\n",
            "orbicient/layer.json": JSON.stringify({ ...manifest, removePaths: [] }),
          }),
        ),
      });

      expect(result).toMatchObject({ status: "held", holds: ["privacy-repair"] });
      expect(yield* f.originMain()).toBe(f.layered);
      const report = yield* (yield* FileSystem.FileSystem).readFileString(result.reportPath);
      expect(report).toContain("orbicient/layer.json");
    }),
  );

  it.effect("a check repair that drops a patch fails the repair", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/api.ts": "src/guard.ts\n" });

      // Undoing 0002's change makes the refresh drop it from the series.
      const result = yield* runSync({
        ...f.options("quick"),
        exec: fakeExec(
          [],
          undefined,
          editingAgent({
            "src/guard.ts": "guard\nuses api\n",
            "src/app.ts": "// Orbicient Code\none\ntwo\ntwo and a half\nthree\n",
          }),
        ),
      });

      expect(result).toMatchObject({ status: "held", holds: ["checks-unrepaired"] });
      expect(yield* f.originMain()).toBe(f.layered);
      const report = yield* (yield* FileSystem.FileSystem).readFileString(result.reportPath);
      expect(report).toContain("dropped 0002-second.patch");
      expect(yield* f.heldRepairs()).toEqual([]);
    }),
  );

  it.effect("a held repair never collides with an earlier held branch", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/api.ts": "src/guard.ts\n" });
      const edits = {
        "src/guard.ts": "guard\nuses api\n",
        "orbicient/allowed-addresses.json": '["tracker.example"]\n',
      };
      const first = yield* runSync({
        ...f.options("quick"),
        exec: fakeExec([], undefined, editingAgent(edits)),
      });
      // The same run again, at the same clock time, with a different repair.
      const second = yield* runSync({
        ...f.options("quick"),
        exec: fakeExec(
          [],
          undefined,
          editingAgent({ ...edits, "orbicient/allowed-addresses.json": '["other.example"]\n' }),
        ),
      });

      expect(first).toMatchObject({ status: "held", holds: ["privacy-repair"] });
      expect(second).toMatchObject({ status: "held", holds: ["privacy-repair"] });
      expect(second.heldRepair).not.toBe(first.heldRepair);
      expect(yield* f.heldRepairs()).toHaveLength(2);
    }),
  );

  it.effect("a feature-patch repair that edits a path a privacy patch writes is held", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      const privacy = yield* f.t.patch({ "src/other.ts": ["other\n", "other, kept private\n"] });
      const previous = yield* f.layerCommit({
        "orbicient/patches/0100-privacy.patch": privacy,
        "orbicient/patches/series": "0100-privacy.patch\n0001-first.patch\n0002-second.patch\n",
        "src/other.ts": "other, kept private\n",
      });
      yield* f.t3Commit({ "src/b.ts": "b1\nbee\nb3\n" });

      // Repairing 0001, the agent also undoes 0100's change; that edit would join 0001.
      const result = yield* runSync({
        ...f.options("quick"),
        exec: fakeExec(
          [],
          undefined,
          editingAgent({ "src/b.ts": "b1\nBEE\nb3\n", "src/other.ts": "other\n" }),
        ),
      });

      expect(result).toMatchObject({ status: "held", holds: ["privacy-repair"] });
      expect(yield* f.originMain()).toBe(previous);
      const report = yield* (yield* FileSystem.FileSystem).readFileString(result.reportPath);
      expect(report).toContain("0001-first.patch now writes src/other.ts");
    }),
  );

  it.effect("a repairable patch that shares a file with a protected patch is held", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const edit = (from: string, to: string) =>
        `diff --git a/src/shared.ts b/src/shared.ts\n--- a/src/shared.ts\n+++ b/src/shared.ts\n@@ -1 +1 @@\n-${from}\n+${to}\n`;
      const layer = Effect.fn("test.layer")(function* (name: string, feature: string) {
        const dir = path.join(root, name, "orbicient");
        yield* fs.makeDirectory(path.join(dir, "patches"), { recursive: true });
        yield* fs.writeFileString(
          path.join(dir, "layer.json"),
          JSON.stringify({
            removePaths: [],
            repairable: { patches: ["0300-feature.patch"], files: [] },
            ownFilesDir: "orbicient/files",
            patchSeries: "orbicient/patches/series",
          }),
        );
        yield* fs.writeFileString(
          path.join(dir, "patches", "series"),
          "0100-privacy.patch\n0300-feature.patch\n",
        );
        yield* fs.writeFileString(path.join(dir, "patches", "0100-privacy.patch"), edit("a", "b"));
        yield* fs.writeFileString(path.join(dir, "patches", "0300-feature.patch"), feature);
        return path.join(root, name);
      });
      const before = yield* layer("before", edit("b", "c"));
      const after = yield* layer("after", edit("b", "d"));

      const compared = yield* compareLayers(before, after);

      expect(compared.privacy).toContain(
        "0300-feature.patch writes src/shared.ts, which 0100-privacy.patch also writes",
      );
    }).pipe(Effect.scoped),
  );

  it.effect("a patch repair that only changes another file's mode is held", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      const previous = f.layered;
      yield* f.t3Commit({ "src/b.ts": "b1\nbee\nb3\n" });
      // A mode change writes no ---/+++ lines, only the diff --git header.
      const chmodAgent: FakeAgent = (dir) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* fs.writeFileString(path.join(dir, "src/b.ts"), "b1\nBEE\nb3\n");
          yield* fs.chmod(path.join(dir, "src/other.ts"), 0o755);
          return { ok: true, output: "repaired" };
        }).pipe(Effect.orDie);

      const result = yield* runSync({
        ...f.options("quick"),
        exec: fakeExec([], undefined, chmodAgent),
      });

      expect(result).toMatchObject({ status: "held", holds: ["privacy-repair"] });
      expect(yield* f.originMain()).toBe(previous);
      const report = yield* (yield* FileSystem.FileSystem).readFileString(result.reportPath);
      expect(report).toContain("0001-first.patch now writes src/other.ts");
    }),
  );

  it.effect("a repair that guts orbicientDataFolder.ts is held", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      const folder = "apps/server/src/orbicientDataFolder.ts";
      const previous = yield* f.layerCommit({
        ["orbicient/files/" + folder]: "refuseT3CodeDataFolder()\n",
        [folder]: "refuseT3CodeDataFolder()\n",
      });
      yield* f.t3Commit({ "src/api.ts": "src/guard.ts\n" });

      const result = yield* runSync({
        ...f.options("quick"),
        exec: fakeExec(
          [],
          undefined,
          editingAgent({ "src/guard.ts": "guard\nuses api\n", [folder]: "export {};\n" }),
        ),
      });

      expect(result).toMatchObject({ status: "held", holds: ["privacy-repair"] });
      expect(yield* f.originMain()).toBe(previous);
      const report = yield* (yield* FileSystem.FileSystem).readFileString(result.reportPath);
      expect(report).toContain(folder);
    }),
  );

  it.effect("a repair that changes 0300 is held", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      const previous = yield* addPatch(f, "0300-layer-tooling-scripts.patch");
      yield* f.t3Commit({ "src/api.ts": "src/guard.ts\nsrc/other.ts\n" });

      // The refresh folds the edit to src/other.ts into 0300, the last patch that writes it.
      const result = yield* runSync({
        ...f.options("quick"),
        exec: fakeExec(
          [],
          undefined,
          editingAgent({
            "src/guard.ts": "guard\nuses api\n",
            "src/other.ts": "other, patched\nuses api\n",
          }),
        ),
      });

      expect(result).toMatchObject({ status: "held", holds: ["privacy-repair"] });
      expect(yield* f.originMain()).toBe(previous);
      const report = yield* (yield* FileSystem.FileSystem).readFileString(result.reportPath);
      expect(report).toContain("0300-layer-tooling-scripts.patch");
    }),
  );

  it.effect("a repair that changes 0306 is held", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      const previous = yield* addPatch(f, "0306-no-home-folder-skills.patch");
      yield* f.t3Commit({ "src/other.ts": "other, changed by T3\n" });

      const result = yield* runSync({
        ...f.options("quick"),
        exec: fakeExec(
          [],
          undefined,
          editingAgent({ "src/other.ts": "other, changed by T3, patched\n" }),
        ),
      });

      expect(result).toMatchObject({ status: "held", holds: ["privacy-repair"] });
      expect(yield* f.originMain()).toBe(previous);
      const report = yield* (yield* FileSystem.FileSystem).readFileString(result.reportPath);
      expect(report).toContain("0306-no-home-folder-skills.patch");
      expect(yield* f.heldRepairs()).toHaveLength(1);
    }),
  );

  it.effect("a repair of 0302 confined to its own paths ships", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      yield* addPatch(f, "0302-along-reader.patch");
      const t3Next = yield* f.t3Commit({ "src/other.ts": "other, changed by T3\n" });

      const result = yield* runSync({
        ...f.options("quick"),
        exec: fakeExec(
          [],
          undefined,
          editingAgent({ "src/other.ts": "other, changed by T3, patched\n" }),
        ),
      });

      expect(result).toMatchObject({ status: "shipped", t3Commit: t3Next, holds: [] });
      const shipped = result.orbicientCommit!;
      expect(yield* f.originMain()).toBe(shipped);
      expect(yield* f.t.git(f.dir, "show", `${shipped}:src/other.ts`)).toBe(
        "other, changed by T3, patched",
      );
      expect(yield* f.heldRepairs()).toEqual([]);
    }),
  );

  it.effect("a full run labels fully tested", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      const t3Next = yield* f.t3Commit({ "src/new.ts": "new in T3\n" });
      const calls: Call[] = [];
      // T3's own failure and a known machine failure fail the layered run; neither holds it.
      const exec = fakeExec(
        calls,
        failingIn(
          ["src/t3.test.ts > broken in T3"],
          ["src/t3.test.ts > broken in T3", "src/machine.test.ts > needs a GPU"],
        ),
      );
      // The machine baseline is layer data, committed on main after the last sync.
      const previous = yield* f.layerCommit({
        "orbicient/test-baseline.json": JSON.stringify({
          failures: [{ test: "src/machine.test.ts > needs a GPU", reason: "no GPU on this Mac" }],
        }),
      });

      const result = yield* runSync({
        mode: "full",
        repo: f.dir,
        reportDir: f.reportDir,
        stateDir: f.stateDir,
        exec,
        generateCatalogs: generateCatalogsStandIn,
      });

      expect(result).toMatchObject({
        status: "shipped",
        t3Commit: t3Next,
        label: "fully tested",
        holds: [],
      });
      expect(
        yield* f.t.git(f.dir, "rev-list", "--parents", "-n", "1", result.orbicientCommit!),
      ).toBe(`${result.orbicientCommit} ${previous} ${t3Next}`);
      const fullRuns = calls.filter((call) => call.command.join(" ") === "vp run -r test");
      expect(fullRuns).toHaveLength(2);
      for (const run of fullRuns) expect(run.env?.HOME).toBeDefined();
      expect(fullRuns.every((run) => run.env?.HOME !== process.env.HOME)).toBe(true);
    }),
  );

  it.effect("a test failure beyond the baseline holds the sync, and the baseline is cached", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/new.ts": "new in T3\n" });
      const calls: Call[] = [];
      const exec = fakeExec(
        calls,
        failingIn(
          ["src/t3.test.ts > broken in T3"],
          ["src/t3.test.ts > broken in T3", "src/app.test.ts > broken by the layer"],
        ),
      );
      const options = {
        mode: "full" as const,
        repo: f.dir,
        reportDir: f.reportDir,
        stateDir: f.stateDir,
        exec,
        generateCatalogs: generateCatalogsStandIn,
      };

      const first = yield* runSync(options);
      const second = yield* runSync(options);

      expect(first).toMatchObject({ status: "held", holds: ["tests-beyond-baseline"] });
      expect(second).toMatchObject({ status: "held", holds: ["tests-beyond-baseline"] });
      expect(yield* f.originMain()).toBe(f.layered);
      // The unlayered T3 suite ran once; the second run took its failures from the cache.
      const fullRuns = calls.filter((call) => call.command.join(" ") === "vp run -r test");
      expect(fullRuns).toHaveLength(3);
    }),
  );

  it.effect("T3's baseline never installs or tests what the layer removes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* syncFixture();
      const manifest = JSON.parse(yield* fs.readFileString(f.dir + "/orbicient/layer.json"));
      yield* f.layerCommit({
        "orbicient/layer.json": JSON.stringify({
          ...manifest,
          removePaths: [...manifest.removePaths, "packages/removed/**"],
        }),
      });
      const t3Next = yield* f.t3Commit({
        "packages/removed/package.json": '{ "dependencies": { "only-here": "1.0.0" } }\n',
        "packages/removed/src/removed.test.ts": "a test of a removed feature\n",
      });
      // A baseline cached from T3's raw tree by an earlier version of the sync.
      yield* f.t.write(
        f.stateDir,
        `t3-baseline/${t3Next}.json`,
        JSON.stringify({ t3Commit: t3Next, failures: [] }),
      );
      const seen: Array<{ command: string; layered: boolean; removed: boolean }> = [];
      const inner = fakeExec([]);
      const exec: Exec = (dir, command, options) =>
        Effect.gen(function* () {
          const layered = yield* fs
            .exists(dir + "/orbicient/layer.json")
            .pipe(Effect.orElseSucceed(() => false));
          const removed = yield* Effect.forEach(
            ["packages/removed/package.json", "packages/removed/src/removed.test.ts"],
            (file) => fs.exists(dir + "/" + file).pipe(Effect.orElseSucceed(() => false)),
          );
          seen.push({ command: command.join(" "), layered, removed: removed.some(Boolean) });
          return yield* inner(dir, command, options);
        });

      const result = yield* runSync({ ...f.options("full"), exec });

      expect(result).toMatchObject({ status: "shipped", label: "fully tested" });
      const baseline = seen.filter((call) => !call.layered);
      expect(baseline.map((call) => call.command)).toEqual([
        "vp i --frozen-lockfile",
        "vp run -r test",
      ]);
      expect(baseline.every((call) => !call.removed)).toBe(true);
    }),
  );

  it.effect("the sync never quits, restarts or installs the app", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/new.ts": "new in T3\n" });
      const calls: Call[] = [];
      const spawned: string[][] = [];
      const recording = Layer.effect(
        ChildProcessSpawner.ChildProcessSpawner,
        Effect.gen(function* () {
          const real = yield* ChildProcessSpawner.ChildProcessSpawner;
          return ChildProcessSpawner.make((command) => {
            if (command._tag === "StandardCommand")
              spawned.push([command.command, ...command.args.map(String)]);
            return real.spawn(command);
          });
        }),
      );
      const kill = vi.spyOn(process, "kill");

      const result = yield* runSync({
        mode: "full",
        repo: f.dir,
        reportDir: f.reportDir,
        stateDir: f.stateDir,
        exec: fakeExec(calls),
        generateCatalogs: generateCatalogsStandIn,
      }).pipe(Effect.provide(recording));
      kill.mockRestore();

      expect(result.status).toBe("shipped");
      expect(kill).not.toHaveBeenCalled();
      // Everything the sync spawns itself is git or the installed formatter; the rest goes through
      // the checks' runner.
      expect(spawned.length).toBeGreaterThan(0);
      expect(
        spawned.every(
          ([command, first]) =>
            command === "git" || (command!.endsWith("/node_modules/.bin/vp") && first === "fmt"),
        ),
      ).toBe(true);
      const commands = [...spawned, ...calls.map((call) => [...call.command])].map((command) =>
        command.join(" "),
      );
      const appControl =
        /\b(kill|pkill|killall|osascript|launchctl|open)\b|\.app\b|release-nightly|orbicient:install|install\.ts/;
      expect(commands.filter((command) => appControl.test(command))).toEqual([]);
      // No install step is reachable from the sync: it imports no install module.
      const source = yield* fs.readFileString(
        path.join(path.dirname(new URL(import.meta.url).pathname), "sync.ts"),
      );
      const imports = [...source.matchAll(/^import .* from "(.+)";$/gm)].map((match) => match[1]);
      expect(imports.filter((module) => /install|nightly/i.test(module!))).toEqual([]);
    }),
  );
  it.effect(
    "a test file that fails to load holds the sync even when a known failure is present",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const f = yield* syncFixture();
        yield* f.t3Commit({ "src/new.ts": "new in T3\n" });

        const result = yield* runSync({
          ...f.options("full"),
          exec: fakeExec(
            [],
            failingIn(
              ["src/t3.test.ts > broken in T3"],
              ["src/t3.test.ts > broken in T3", "src/loads.test.ts"],
            ),
          ),
        });

        expect(result).toMatchObject({ status: "held", holds: ["tests-beyond-baseline"] });
        expect(yield* f.originMain()).toBe(f.layered);
        expect(yield* fs.readFileString(result.reportPath)).toContain(
          "tests-beyond-baseline: src/loads.test.ts",
        );
      }),
  );

  it.effect("a package whose test script dies before vitest starts holds the sync", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/new.ts": "new in T3\n" });
      const known = ["src/t3.test.ts > broken in T3"];
      // One package fails only on the known test; the other dies before vitest prints anything.
      const died: CommandResult = {
        ok: false,
        output: [
          " FAIL  src/t3.test.ts > broken in T3",
          " Test Files  1 failed (1)",
          "      Tests  1 failed | 3 passed (4)",
          "",
          "sh: vitest: command not found",
          "",
          "---",
          "vp run: 0/2 successful. (Run `vp run --last-details` for full details)",
        ].join("\n"),
      };

      const result = yield* runSync({
        ...f.options("full"),
        exec: fakeExec([], (layered) => (layered ? died : suiteOutput(known))),
      });

      expect(result).toMatchObject({ status: "held", holds: ["tests-beyond-baseline"] });
      expect(yield* f.originMain()).toBe(f.layered);
      expect(yield* fs.readFileString(result.reportPath)).toContain("no test name accounts for");
    }),
  );

  it("failing test names account for every failure the run reports", () => {
    const unnamed = (output: string, ok = false) =>
      failingTests({ ok, output }).some((name) => name.includes("no test name accounts for"));
    expect(failingTests(suiteOutput(["src/a.test.ts > one", "src/b.test.ts"]))).toEqual([
      "src/a.test.ts > one",
      "src/b.test.ts",
    ]);
    expect(failingTests(suiteOutput([]))).toEqual([]);
    expect(unnamed("Segmentation fault")).toBe(true);
    expect(
      unnamed(" FAIL  src/a.test.ts > one\n Test Files  1 failed (1)\n      Tests  2 failed (2)"),
    ).toBe(true);
    expect(
      unnamed(
        " FAIL  src/a.test.ts > one\n Test Files  1 failed (1)\n      Tests  1 failed (1)\n     Errors  1 error\nvp run: 0/1 successful.",
      ),
    ).toBe(true);
  });

  it.effect("a second run while one is running is skipped", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/new.ts": "new in T3\n" });
      const lockFile = path.join(f.stateDir, "sync.lock");
      const lock = JSON.stringify({ pid: process.pid, startedAt: "2026-12-19T03:00:00.000Z" });
      yield* fs.makeDirectory(f.stateDir, { recursive: true });
      yield* fs.writeFileString(lockFile, lock);
      const calls: Call[] = [];

      const result = yield* runSync({ ...f.options("quick"), exec: fakeExec(calls) });

      expect(result).toMatchObject({ status: "skipped", holds: [] });
      expect(result.orbicientCommit).toBeUndefined();
      expect(calls).toEqual([]);
      // It did not even fetch.
      const fetched = yield* Effect.exit(
        f.t.git(f.dir, "rev-parse", "--verify", "-q", "refs/remotes/upstream/main"),
      );
      expect(Exit.isFailure(fetched)).toBe(true);
      expect(yield* f.originMain()).toBe(f.layered);
      expect(yield* fs.readFileString(lockFile)).toBe(lock);
      const report = yield* fs.readFileString(result.reportPath);
      expect(report).toContain("skipped");
      expect(report).toContain(`pid ${process.pid}`);
    }),
  );

  it.effect("a stale lock is taken over", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/new.ts": "new in T3\n" });
      const lockFile = path.join(f.stateDir, "sync.lock");
      yield* fs.makeDirectory(f.stateDir, { recursive: true });
      yield* fs.writeFileString(
        lockFile,
        JSON.stringify({ pid: 99_999_999, startedAt: "2026-12-18T03:00:00.000Z" }),
      );

      const result = yield* runSync({ ...f.options("quick"), exec: fakeExec([]) });

      expect(result.status).toBe("shipped");
      expect(yield* f.originMain()).toBe(result.orbicientCommit);
      expect(yield* fs.exists(lockFile)).toBe(false);
    }),
  );

  it.effect("a lock older than a sync interval is taken over even if its process is alive", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/new.ts": "new in T3\n" });
      const lockFile = path.join(f.stateDir, "sync.lock");
      yield* fs.makeDirectory(f.stateDir, { recursive: true });
      // The test runner's PID stands in for a reused one; the test clock starts at 1970.
      yield* fs.writeFileString(
        lockFile,
        JSON.stringify({ pid: process.pid, startedAt: "1969-12-31T00:00:00.000Z" }),
      );

      const result = yield* runSync({ ...f.options("quick"), exec: fakeExec([]) });

      expect(result.status).toBe("shipped");
      expect(yield* fs.exists(lockFile)).toBe(false);
    }),
  );

  it.effect("a step that exceeds its timeout fails its check and its process is stopped", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/new.ts": "new in T3\n" });
      const calls: Call[] = [];
      const pidFile = path.join(f.t.root, "typecheck.pid");
      const hang = `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`;
      const exec: Exec = (dir, command, options) =>
        command.join(" ").startsWith(TYPE_CHECK)
          ? execCommand(dir, ["node", "-e", hang], options)
          : fakeExec(calls)(dir, command, options);

      // The time limit runs on the real clock, not the test clock.
      const result = yield* TestClock.withLive(
        runSync({ ...f.options("quick"), exec, timeouts: { typecheck: "2 seconds" } }),
      );

      expect(result).toMatchObject({ status: "held", holds: ["checks-unrepaired"] });
      expect(yield* f.originMain()).toBe(f.layered);
      const report = yield* fs.readFileString(result.reportPath);
      expect(report).toContain("- typecheck: FAIL");
      expect(report).toContain("ran longer than");
      expect(isAlive(Number(yield* fs.readFileString(pidFile)))).toBe(false);
      expect(calls.map((call) => call.command.join(" "))).toContain("vp run icons:check");
    }),
  );

  it.effect("a baseline failure branding renames still matches the layered failure", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/new.ts": "new in T3\n" });

      const result = yield* runSync({
        ...f.options("full"),
        exec: fakeExec(
          [],
          failingIn(
            ["src/app.test.ts > shows T3 Code"],
            ["src/app.test.ts > shows Orbicient Code"],
          ),
        ),
      });

      expect(result).toMatchObject({ status: "shipped", label: "fully tested", holds: [] });
    }),
  );

  it.effect("the layer tests run under a scratch HOME", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/new.ts": "new in T3\n" });
      yield* f.layerCommit({ "orbicient/files/src/guard.test.ts": "guard test\n" });
      const calls: Call[] = [];

      const result = yield* runSync({ ...f.options("quick"), exec: fakeExec(calls) });

      expect(result.status).toBe("shipped");
      const layerTests = calls.find((call) => call.command.slice(0, 3).join(" ") === "vp test run");
      expect(layerTests?.command).toContain("src/guard.test.ts");
      expect(layerTests?.env?.HOME).toBeDefined();
      expect(layerTests?.env?.HOME).not.toBe(REAL_HOME);
    }),
  );

  it.effect("the command runner reports the exit code and the merged output without colours", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-exec-" });

      const failed = yield* execCommand(dir, [
        "node",
        "-e",
        'process.stdout.write("\\u001b[31mout\\u001b[39m\\n"); process.stderr.write("err\\n"); process.exit(3)',
      ]);
      const passed = yield* execCommand(dir, ["node", "-e", "console.log('fine')"]);

      expect(failed.ok).toBe(false);
      expect(failed.output).toContain("out\n");
      expect(failed.output).toContain("err\n");
      expect(failed.output).not.toContain("\u001b");
      expect(passed).toEqual({ ok: true, output: "fine\n" });
    }),
  );
});
