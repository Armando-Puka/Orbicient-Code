import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process";
import { generateCatalogsStandIn, layerFixture } from "./layerFixture.ts";
import { type Exec, runSync } from "./sync.ts";
import { verifyLayer } from "./verifyLayer.ts";

type Call = { dir: string; command: ReadonlyArray<string>; env?: Record<string, string> };

/**
 * Stands in for the commands the sync runs in a tree. The guard reports an outside address when the
 * tree holds src/tracker.ts; the full suite reports the failures `failing` gives for the tree.
 */
const fakeExec = (
  calls: Call[],
  failing: (layered: boolean) => ReadonlyArray<string> = () => [],
): Exec =>
  Effect.fn("fakeExec")(function* (dir, command, env) {
    const fs = yield* FileSystem.FileSystem;
    calls.push({ dir, command, ...(env ? { env } : {}) });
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
      const failures = failing(layered);
      return {
        ok: failures.length === 0,
        output: failures.map((name) => ` FAIL  ${name}`).join("\n"),
      };
    }
    return { ok: true, output: "" };
  });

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
  return { t, dir, t3, layered, origin, t3Commit, originMain, layerCommit, reportDir, stateDir };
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
      const exec = fakeExec(calls, (layered) =>
        layered
          ? ["src/t3.test.ts > broken in T3", "src/machine.test.ts > needs a GPU"]
          : ["src/t3.test.ts > broken in T3"],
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
      const exec = fakeExec(calls, (layered) =>
        layered
          ? ["src/t3.test.ts > broken in T3", "src/app.test.ts > broken by the layer"]
          : ["src/t3.test.ts > broken in T3"],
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
});
