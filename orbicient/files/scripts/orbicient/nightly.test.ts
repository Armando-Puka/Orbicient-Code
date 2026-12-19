import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { gitOk } from "./layer.ts";
import { NIGHTLY_APP_NAME, buildNightly, type NightlyBuilder } from "./nightly.ts";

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

const NOON_19_DEC = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-19T12:00:00Z"));

const plist = (version: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.orbicient.code</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>
`;

const nightlyFixture = Effect.fn("nightlyFixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-nightly-test-" });
  const repo = path.join(root, "repo");
  const builds = path.join(root, "Orbicient Upgrades");
  const git = (cwd: string, ...args: string[]) =>
    gitOk(cwd, [...FIXTURE_GIT, ...args]).pipe(Effect.map((out) => out.trim()));
  const write = Effect.fn("nightlyFixture.write")(function* (file: string, body: string) {
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, body);
  });
  yield* fs.makeDirectory(repo, { recursive: true });
  yield* git(repo, "init", "-q", "-b", "main");
  yield* write(path.join(repo, "apps/server/package.json"), '{ "version": "0.1.13" }\n');
  yield* git(repo, "add", "-A");
  yield* git(repo, "commit", "-q", "-m", "base");
  const commit = yield* git(repo, "rev-parse", "HEAD");

  /** A build left by an earlier run, shaped as buildNightly leaves one. */
  const priorBuild = Effect.fn("nightlyFixture.priorBuild")(function* (stamp: string) {
    const version = `0.1.13-nightly.${stamp}`;
    const dir = path.join(builds, `Orbicient-Nightly-${stamp}`);
    yield* write(
      path.join(dir, "nightly.json"),
      JSON.stringify({ version, commit, label: "quick-checked", app: NIGHTLY_APP_NAME }),
    );
    yield* write(path.join(dir, "app", NIGHTLY_APP_NAME, "Contents/Info.plist"), plist(version));
    return dir;
  });

  const seen: Array<{ treeDir: string; version: string; packageJson: string }> = [];
  const builder: NightlyBuilder = ({ treeDir, version, outputDir }) =>
    Effect.gen(function* () {
      seen.push({
        treeDir,
        version,
        packageJson: yield* fs.readFileString(path.join(treeDir, "apps/server/package.json")),
      });
      yield* write(
        path.join(outputDir, "mac-arm64", NIGHTLY_APP_NAME, "Contents/Info.plist"),
        plist(version),
      );
    }).pipe(Effect.orDie);

  const buildDirs = Effect.gen(function* () {
    return (yield* fs.readDirectory(builds)).sort();
  });
  const worktrees = git(repo, "worktree", "list", "--porcelain").pipe(
    Effect.map((out) => out.split("\n").filter((line) => line.startsWith("worktree ")).length),
  );
  return { root, repo, builds, commit, priorBuild, builder, seen, buildDirs, worktrees, write };
});

it.layer(NodeServices.layer)("nightly builds", (it) => {
  it.effect("prunes to the last 3 builds", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const t = yield* nightlyFixture();
      yield* t.priorBuild("20261216.1");
      yield* t.priorBuild("20261217.1");
      yield* t.priorBuild("20261218.1");
      yield* t.priorBuild("20261219.1");
      // Not a Nightly build; other tools keep their upgrades in the same folder.
      yield* t.write(path.join(t.builds, "Along-Player-20261214.2/upgrade.mjs"), "keep\n");

      yield* TestClock.setTime(NOON_19_DEC);
      const result = yield* buildNightly(t.commit, "fully tested", {
        repo: t.repo,
        buildsDir: t.builds,
        builder: t.builder,
        installedApp: path.join(t.root, "nowhere", NIGHTLY_APP_NAME),
      });

      expect(result.version).toBe("0.1.13-nightly.20261219.2");
      expect(result.appPath).toBe(
        path.join(t.builds, "Orbicient-Nightly-20261219.2", "app", NIGHTLY_APP_NAME),
      );
      expect(yield* fs.exists(path.join(result.appPath, "Contents/Info.plist"))).toBe(true);
      expect(
        JSON.parse(
          yield* fs.readFileString(
            path.join(t.builds, "Orbicient-Nightly-20261219.2", "nightly.json"),
          ),
        ),
      ).toMatchObject({ version: result.version, commit: t.commit, label: "fully tested" });
      expect(yield* t.buildDirs).toEqual([
        "Along-Player-20261214.2",
        "Orbicient-Nightly-20261218.1",
        "Orbicient-Nightly-20261219.1",
        "Orbicient-Nightly-20261219.2",
      ]);
      // Built from a clean worktree of the commit, never the checkout, and the worktree is gone.
      expect(t.seen).toHaveLength(1);
      expect(t.seen[0]!.treeDir).not.toBe(t.repo);
      expect(t.seen[0]!.version).toBe(result.version);
      expect(t.seen[0]!.packageJson).toContain('"0.1.13"');
      expect(yield* t.worktrees).toBe(1);
    }),
  );

  it.effect("pruning never removes the installed build", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const t = yield* nightlyFixture();
      const installed = yield* t.priorBuild("20261215.1");
      yield* t.priorBuild("20261216.1");
      yield* t.priorBuild("20261217.1");
      yield* t.priorBuild("20261218.1");
      const installedApp = path.join(t.root, "release-nightly/app", NIGHTLY_APP_NAME);
      yield* t.write(
        path.join(installedApp, "Contents/Info.plist"),
        plist("0.1.13-nightly.20261215.1"),
      );

      yield* TestClock.setTime(NOON_19_DEC);
      yield* buildNightly(t.commit, "quick-checked", {
        repo: t.repo,
        buildsDir: t.builds,
        builder: t.builder,
        installedApp,
      });

      expect(yield* t.buildDirs).toEqual([
        path.basename(installed),
        "Orbicient-Nightly-20261217.1",
        "Orbicient-Nightly-20261218.1",
        "Orbicient-Nightly-20261219.1",
      ]);
    }),
  );

  it.effect("numbering skips past any folder left for the day, recorded or not", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const t = yield* nightlyFixture();
      yield* t.priorBuild("20261219.1");
      // Half-made by an interrupted build: no nightly.json.
      yield* t.write(path.join(t.builds, "Orbicient-Nightly-20261219.3/out/partial"), "x\n");

      yield* TestClock.setTime(NOON_19_DEC);
      const result = yield* buildNightly(t.commit, "quick-checked", {
        repo: t.repo,
        buildsDir: t.builds,
        builder: t.builder,
        installedApp: path.join(t.root, "nowhere", NIGHTLY_APP_NAME),
      });

      expect(result.version).toBe("0.1.13-nightly.20261219.4");
      expect(
        yield* fs.exists(path.join(t.builds, "Orbicient-Nightly-20261219.3/out/partial")),
      ).toBe(true);
    }),
  );
});
