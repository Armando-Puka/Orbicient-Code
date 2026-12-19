import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcessSpawner } from "effect/process";
import { generateCatalogsStandIn, layerFixture } from "./layerFixture.ts";
import { type CommandResult, type Exec, execCommand, failingTests, runSync } from "./sync.ts";
import { verifyLayer } from "./verifyLayer.ts";

type Call = { dir: string; command: ReadonlyArray<string>; env?: Record<string, string> };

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

/**
 * Stands in for the commands the sync runs in a tree. The guard reports an outside address when the
 * tree holds src/tracker.ts; the full suite prints what `suite` gives for the tree.
 */
const fakeExec = (
  calls: Call[],
  suite: (layered: boolean) => CommandResult = () => suiteOutput([]),
): Exec =>
  Effect.fn("fakeExec")(function* (dir, command, options) {
    const fs = yield* FileSystem.FileSystem;
    calls.push({ dir, command, ...(options?.env ? { env: options.env } : {}) });
    const line = command.join(" ");
    if (line.includes("forbidden-patterns-check")) {
      const tracker = yield* fs
        .exists(dir + "/src/tracker.ts")
        .pipe(Effect.orElseSucceed(() => false));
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
  const options = (mode: "quick" | "full") => ({
    mode,
    repo: dir,
    reportDir,
    stateDir,
    generateCatalogs: generateCatalogsStandIn,
  });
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
    options,
  };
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
      expect(commands).toEqual([
        "vp i --frozen-lockfile",
        `node scripts/forbidden-patterns-check.ts --packages-since ${f.layered}`,
        "vp run typecheck",
        "vp run lint",
        "vp run i18n:check",
        "vp run icons:check",
      ]);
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

  it.effect("a patch that no longer applies holds the sync", () =>
    Effect.gen(function* () {
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/b.ts": "b1\nbee\nb3\n" });
      const calls: Call[] = [];

      const result = yield* runSync({
        mode: "quick",
        repo: f.dir,
        reportDir: f.reportDir,
        stateDir: f.stateDir,
        exec: fakeExec(calls),
        generateCatalogs: generateCatalogsStandIn,
      });

      expect(result).toMatchObject({ status: "held", holds: ["patch-unrepaired"] });
      expect(yield* f.originMain()).toBe(f.layered);
      expect(calls).toEqual([]);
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
      // Everything the sync spawns itself is git; the rest goes through the checks' runner.
      expect(spawned.length).toBeGreaterThan(0);
      expect(spawned.every(([command]) => command === "git")).toBe(true);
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

  it.effect("a step that exceeds its timeout fails the run and its process is stopped", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const f = yield* syncFixture();
      yield* f.t3Commit({ "src/new.ts": "new in T3\n" });
      const calls: Call[] = [];
      const pidFile = path.join(f.t.root, "typecheck.pid");
      const hang = `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`;
      const exec: Exec = (dir, command, options) =>
        command.join(" ") === "vp run typecheck"
          ? execCommand(dir, ["node", "-e", hang], options)
          : fakeExec(calls)(dir, command, options);

      // The time limit runs on the real clock, not the test clock.
      const result = yield* TestClock.withLive(
        runSync({ ...f.options("quick"), exec, timeouts: { typecheck: "2 seconds" } }),
      );

      expect(result.status).toBe("failed");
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
