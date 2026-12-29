import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { applyLayer, applyPatchSeries } from "./layer.ts";

const fixture = Effect.fn("layerTest.fixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const root = yield* fs.makeTempDirectoryScoped();
  const git = (cwd: string, ...args: string[]) =>
    spawner.string(
      ChildProcess.make(
        "git",
        [
          "-c",
          "user.name=Fixture",
          "-c",
          "user.email=fixture@example.invalid",
          "-c",
          "commit.gpgSign=false",
          "-c",
          "core.hooksPath=/dev/null",
          ...args,
        ],
        { cwd },
      ),
    );
  const write = Effect.fn("layerTest.write")(function* (dir: string, file: string, body: string) {
    const target = path.join(dir, file);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFileString(target, body);
  });
  const read = (dir: string, file: string) => fs.readFileString(path.join(dir, file));
  const exists = (dir: string, file: string) => fs.exists(path.join(dir, file));
  const repo = Effect.fn("layerTest.repo")(function* (name: string, files: Record<string, string>) {
    const dir = path.join(root, name);
    yield* fs.makeDirectory(dir);
    yield* git(dir, "init", "-q", "-b", "main");
    for (const [file, body] of Object.entries(files)) yield* write(dir, file, body);
    yield* git(dir, "add", "-A");
    yield* git(dir, "commit", "-q", "--allow-empty", "-m", "base");
    return dir;
  });
  const layer = Effect.fn("layerTest.layer")(function* (input: {
    removePaths?: string[];
    files?: Record<string, string>;
    series?: string;
    patches?: Record<string, string>;
  }) {
    const dir = path.join(root, "layer");
    yield* write(
      dir,
      "orbicient/layer.json",
      JSON.stringify({
        removePaths: input.removePaths ?? [],
        repairable: { patches: [], files: [] },
        ownFilesDir: "orbicient/files",
        patchSeries: "orbicient/patches/series",
      }),
    );
    yield* write(dir, "orbicient/files/.keep", "");
    for (const [file, body] of Object.entries(input.files ?? {}))
      yield* write(dir, "orbicient/files/" + file, body);
    yield* write(dir, "orbicient/patches/series", input.series ?? "");
    for (const [file, body] of Object.entries(input.patches ?? {}))
      yield* write(dir, "orbicient/patches/" + file, body);
    return dir;
  });
  return { git, write, read, exists, repo, layer };
});

it.layer(NodeServices.layer)("apply layer", (it) => {
  it.effect("removes every path matching a remove glob and nothing else", () =>
    Effect.gen(function* () {
      const t = yield* fixture();
      const tree = yield* t.repo("tree", {
        "apps/marketing/index.ts": "m\n",
        "apps/marketing/pages/home.ts": "h\n",
        "apps/web/src/cloud/Relay.ts": "r\n",
        "apps/web/src/cloud/nested/Sign.ts": "s\n",
        "apps/web/src/view.ts": "v\n",
        "apps/web/src/cloudy.ts": "c\n",
        "infra/main.ts": "i\n",
      });
      const layerDir = yield* t.layer({
        removePaths: ["apps/marketing", "**/cloud/**", "infra/*.ts"],
      });

      const report = yield* applyLayer(tree, layerDir);

      expect(report).toEqual({
        removed: [
          "apps/marketing/index.ts",
          "apps/marketing/pages/home.ts",
          "apps/web/src/cloud/Relay.ts",
          "apps/web/src/cloud/nested/Sign.ts",
          "infra/main.ts",
        ],
        unmatched: [],
        copied: [],
        patches: [],
      });
      expect((yield* t.git(tree, "ls-files")).trim().split("\n")).toEqual([
        "apps/web/src/cloudy.ts",
        "apps/web/src/view.ts",
      ]);
      expect(yield* t.exists(tree, "apps/marketing")).toBe(false);
      expect(yield* t.read(tree, "apps/web/src/view.ts")).toBe("v\n");
    }),
  );

  it.effect("reports each remove glob that matched nothing in the tree", () =>
    Effect.gen(function* () {
      const t = yield* fixture();
      const tree = yield* t.repo("tree", {
        "apps/web/src/cloud/Relay.ts": "r\n",
        "apps/web/src/view.ts": "v\n",
      });
      const layerDir = yield* t.layer({
        removePaths: ["apps/web/src/cloud/**", "apps/server/src/relay/**", "docs/gone.md"],
      });

      const report = yield* applyLayer(tree, layerDir);

      expect(report.removed).toEqual(["apps/web/src/cloud/Relay.ts"]);
      expect(report.unmatched).toEqual(["apps/server/src/relay/**", "docs/gone.md"]);
      expect((yield* t.git(tree, "ls-files")).trim()).toBe("apps/web/src/view.ts");
    }),
  );

  it.effect("copies own files over the tree at the same paths", () =>
    Effect.gen(function* () {
      const t = yield* fixture();
      const tree = yield* t.repo("tree", {
        "apps/web/src/brand.ts": "upstream\n",
        "README.md": "readme\n",
      });
      const layerDir = yield* t.layer({
        files: {
          "apps/web/src/brand.ts": "orbicient\n",
          "apps/server/src/privacy/Guard.ts": "guard\n",
        },
      });

      const report = yield* applyLayer(tree, layerDir);

      expect(report).toEqual({
        removed: [],
        unmatched: [],
        copied: ["apps/server/src/privacy/Guard.ts", "apps/web/src/brand.ts"],
        patches: [],
      });
      expect(yield* t.read(tree, "apps/web/src/brand.ts")).toBe("orbicient\n");
      expect(yield* t.read(tree, "apps/server/src/privacy/Guard.ts")).toBe("guard\n");
      expect(yield* t.read(tree, "README.md")).toBe("readme\n");
      expect(yield* t.exists(tree, ".keep")).toBe(false);
    }),
  );

  it.effect("applies patches in series order", () =>
    Effect.gen(function* () {
      const t = yield* fixture();
      const base = { "src/app.ts": "one\ntwo\nthree\n" };
      const tree = yield* t.repo("tree", base);
      const scratch = yield* t.repo("scratch", base);
      yield* t.write(scratch, "src/app.ts", "one\ntwo\ntwo and a half\nthree\n");
      const first = yield* t.git(scratch, "diff");
      yield* t.git(scratch, "commit", "-q", "-am", "first");
      yield* t.write(scratch, "src/app.ts", "one\ntwo\ntwo and three quarters\nthree\n");
      const second = yield* t.git(scratch, "diff");
      const layerDir = yield* t.layer({
        series: "# Orbicient patches\n\n0002-refine.patch\n0001-add.patch\n",
        patches: { "0001-add.patch": second, "0002-refine.patch": first },
      });

      const report = yield* applyLayer(tree, layerDir);

      expect(report.patches).toEqual([
        { name: "0002-refine.patch", result: "applied" },
        { name: "0001-add.patch", result: "applied" },
      ]);
      expect(yield* t.read(tree, "src/app.ts")).toBe("one\ntwo\ntwo and three quarters\nthree\n");
    }),
  );

  it.effect("reports a patch whose context is gone as missing-context and stops", () =>
    Effect.gen(function* () {
      const t = yield* fixture();
      const tree = yield* t.repo("tree", {
        "src/a.ts": "a1\na2\na3\n",
        "src/b.ts": "rewritten upstream\n",
        "src/c.ts": "c1\nc2\nc3\n",
      });
      const scratch = yield* t.repo("scratch", {
        "src/a.ts": "a1\na2\na3\n",
        "src/b.ts": "b1\nb2\nb3\n",
        "src/c.ts": "c1\nc2\nc3\n",
      });
      const patch = Effect.fn("layerTest.patch")(function* (file: string, body: string) {
        yield* t.write(scratch, file, body);
        const diff = yield* t.git(scratch, "diff");
        yield* t.git(scratch, "checkout", "--", file);
        return diff;
      });
      const layerDir = yield* t.layer({
        series: "a.patch\nb.patch\nc.patch\n",
        patches: {
          "a.patch": yield* patch("src/a.ts", "a1\nA2\na3\n"),
          "b.patch": yield* patch("src/b.ts", "b1\nB2\nb3\n"),
          "c.patch": yield* patch("src/c.ts", "c1\nC2\nc3\n"),
        },
      });

      const report = yield* applyLayer(tree, layerDir);

      expect(report.patches).toEqual([
        { name: "a.patch", result: "applied" },
        { name: "b.patch", result: "missing-context" },
      ]);
      expect(yield* t.read(tree, "src/a.ts")).toBe("a1\nA2\na3\n");
      expect(yield* t.read(tree, "src/b.ts")).toBe("rewritten upstream\n");
      expect(yield* t.read(tree, "src/c.ts")).toBe("c1\nc2\nc3\n");
    }),
  );

  it.effect("reports a patch that merges with conflict markers as conflict and stops", () =>
    Effect.gen(function* () {
      const t = yield* fixture();
      const tree = yield* t.repo("tree", { "src/a.ts": "a1\na2\na3\n", "src/c.ts": "c1\n" });
      yield* t.write(tree, "src/a.ts", "a1\nours\na3\n");
      const ours = yield* t.git(tree, "diff");
      yield* t.git(tree, "checkout", "--", "src/a.ts");
      yield* t.write(tree, "src/c.ts", "C1\n");
      const later = yield* t.git(tree, "diff");
      yield* t.git(tree, "checkout", "--", "src/c.ts");
      yield* t.write(tree, "src/a.ts", "a1\nupstream\na3\n");
      yield* t.git(tree, "commit", "-q", "-am", "upstream moves on");
      const layerDir = yield* t.layer({
        series: "ours.patch\nlater.patch\n",
        patches: { "ours.patch": ours, "later.patch": later },
      });

      const report = yield* applyLayer(tree, layerDir);

      expect(report.patches).toEqual([{ name: "ours.patch", result: "conflict" }]);
      expect(yield* t.read(tree, "src/a.ts")).toContain("<<<<<<<");
      expect(yield* t.read(tree, "src/c.ts")).toBe("c1\n");
    }),
  );

  it.effect("applies a patch to a file changed without staging before the patch step", () =>
    Effect.gen(function* () {
      const t = yield* fixture();
      const tree = yield* t.repo("tree", { "src/app.ts": "one\ntwo\nthree\n" });
      const branded = { "src/app.ts": "ONE\ntwo\nthree\n" };
      const scratch = yield* t.repo("scratch", branded);
      yield* t.write(scratch, "src/app.ts", "ONE\ntwo\ntwo and a half\nthree\n");
      const patch = yield* t.git(scratch, "diff");
      const layerDir = yield* t.layer({ series: "add.patch\n", patches: { "add.patch": patch } });
      yield* t.write(tree, "src/app.ts", branded["src/app.ts"]);

      const patches = yield* applyPatchSeries(tree, layerDir);

      expect(patches).toEqual([{ name: "add.patch", result: "applied" }]);
      expect(yield* t.read(tree, "src/app.ts")).toBe("ONE\ntwo\ntwo and a half\nthree\n");
    }),
  );
});
