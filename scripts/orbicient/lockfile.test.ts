import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { buildCandidate } from "./candidate.ts";
import { gitOk } from "./layer.ts";
import { layerFixture } from "./layerFixture.ts";
import { lockfileChanges, pruneLockfile } from "./lockfile.ts";

const lock = (input: {
  readonly web: Record<string, string>;
  readonly packages: ReadonlyArray<string>;
}) =>
  [
    "---",
    "lockfileVersion: '9.0'",
    "",
    "importers:",
    "",
    "  .:",
    "    packageManagerDependencies:",
    "      pnpm:",
    "        specifier: 12.14.0",
    "        version: 12.14.0",
    "",
    "packages:",
    "",
    "  pnpm@12.14.0:",
    "    resolution: {integrity: sha512-a}",
    "",
    "---",
    "lockfileVersion: '9.0'",
    "",
    "importers:",
    "",
    "  apps/web:",
    "    dependencies:",
    ...Object.entries(input.web).flatMap(([name, version]) => [
      `      ${name}:`,
      "        specifier: catalog:",
      `        version: ${version}`,
    ]),
    "",
    "packages:",
    "",
    ...input.packages.flatMap((key) => [
      `  '${key}':`,
      "    resolution: {integrity: sha512-b}",
      "",
    ]),
    "snapshots:",
    "",
    ...input.packages.flatMap((key) => [`  '${key}': {}`, ""]),
  ].join("\n");

const before = lock({
  web: { "@clerk/react": "6.1.0", react: "19.2.0" },
  packages: ["@clerk/react@6.1.0", "react@19.2.0"],
});

describe("lockfileChanges", () => {
  it("accepts a lockfile that only lost entries", () => {
    const after = lock({ web: { react: "19.2.0" }, packages: ["react@19.2.0"] });
    expect(lockfileChanges(before, after)).toEqual([]);
  });

  it("names a remaining dependency whose resolved version changed", () => {
    const after = lock({ web: { react: "19.2.1" }, packages: ["react@19.2.1"] });
    expect(lockfileChanges(before, after)).toEqual([
      "importers apps/web dependencies react: 19.2.0 -> 19.2.1",
      "packages react@19.2.1: added",
      "snapshots react@19.2.1: added",
    ]);
  });

  it("accepts a remaining package that only lost a peer from a removed package", () => {
    const withPeer = lock({
      web: { "vite-plus": "1.9.0(@astrojs/compiler-rs@0.5.1)(typescript@6.0.3)" },
      packages: ["vite-plus@1.9.0(@astrojs/compiler-rs@0.5.1)(typescript@6.0.3)"],
    });
    const after = lock({
      web: { "vite-plus": "1.9.0(typescript@6.0.3)" },
      packages: ["vite-plus@1.9.0(typescript@6.0.3)"],
    });
    expect(lockfileChanges(withPeer, after)).toEqual([]);
  });

  it("names a remaining package whose applied patch changed", () => {
    const patched = lock({
      web: { effect: "4.2.0(patch_hash=aa)" },
      packages: ["effect@4.2.0(patch_hash=aa)"],
    });
    const after = lock({
      web: { effect: "4.2.0(patch_hash=bb)" },
      packages: ["effect@4.2.0(patch_hash=bb)"],
    });
    expect(lockfileChanges(patched, after)).toEqual([
      "importers apps/web dependencies effect: 4.2.0(patch_hash=aa) -> 4.2.0(patch_hash=bb)",
      "packages effect@4.2.0(patch_hash=bb): added",
      "snapshots effect@4.2.0(patch_hash=bb): added",
    ]);
  });

  it("names a package the lockfile gained", () => {
    const after = lock({
      web: { "@clerk/react": "6.1.0", react: "19.2.0" },
      packages: ["@clerk/react@6.1.0", "react@19.2.0", "scheduler@0.27.0"],
    });
    expect(lockfileChanges(before, after)).toEqual([
      "packages scheduler@0.27.0: added",
      "snapshots scheduler@0.27.0: added",
    ]);
  });
});

const tree = Effect.fn("lockfileTest.tree")(function* (files: Record<string, string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-lockfile-test-" });
  for (const [file, body] of Object.entries(files)) {
    yield* fs.makeDirectory(path.dirname(path.join(dir, file)), { recursive: true });
    yield* fs.writeFileString(path.join(dir, file), body);
  }
  return dir;
});

describe("pruneLockfile", () => {
  it.effect("skips a tree without a lockfile", () =>
    Effect.gen(function* () {
      const dir = yield* tree({ "package.json": "{}\n" });
      let installs = 0;
      const result = yield* pruneLockfile(dir, () => Effect.sync(() => installs++));
      expect(result).toEqual({ pruned: false, removed: 0 });
      expect(installs).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps a removals-only rewrite and counts what it dropped", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* tree({ "pnpm-lock.yaml": before });
      const after = lock({ web: { react: "19.2.0" }, packages: ["react@19.2.0"] });
      const result = yield* pruneLockfile(dir, (treeDir) =>
        fs.writeFileString(treeDir + "/pnpm-lock.yaml", after).pipe(Effect.orDie),
      );
      expect(result).toEqual({ pruned: true, removed: 3 });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("fails when the rewrite changes a remaining package", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* tree({ "pnpm-lock.yaml": before });
      const after = lock({ web: { react: "19.2.1" }, packages: ["react@19.2.1"] });
      const error = yield* Effect.flip(
        pruneLockfile(dir, (treeDir) =>
          fs.writeFileString(treeDir + "/pnpm-lock.yaml", after).pipe(Effect.orDie),
        ),
      );
      expect(error.message).toContain("react: 19.2.0 -> 19.2.1");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("buildCandidate", () => {
  it.effect("prunes the lockfile after the patches that remove a package", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const t = yield* layerFixture();
      const withClerk = '{ "dependencies": { "@clerk/react": "catalog:", "react": "catalog:" } }\n';
      const withoutClerk = '{ "dependencies": { "react": "catalog:" } }\n';
      const dir = yield* tree({ "apps/web/package.json": withClerk, "pnpm-lock.yaml": before });
      yield* gitOk(dir, ["init", "-q"]);
      yield* gitOk(dir, ["add", "-A"]);
      yield* gitOk(dir, [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "commit.gpgSign=false",
        "commit",
        "-qm",
        "t3",
      ]);
      const layer = yield* tree({
        "orbicient/layer.json": JSON.stringify({
          removePaths: [],
          repairable: { patches: [], files: [] },
          ownFilesDir: "orbicient/files",
          patchSeries: "orbicient/patches/series",
        }),
        "orbicient/brand.json": JSON.stringify({
          copyPaths: [],
          copyRules: [],
          identity: [],
          exceptions: { paths: [".git/**"], patterns: [] },
        }),
        "orbicient/files/.keep": "",
        "orbicient/patches/series": "0100-no-clerk.patch\n",
        "orbicient/patches/0100-no-clerk.patch": yield* t.patch({
          "apps/web/package.json": [withClerk, withoutClerk],
        }),
      });
      const seen: Array<string> = [];
      const build = yield* buildCandidate(dir, layer, {
        regenerateCatalogs: false,
        lockfileInstall: (treeDir) =>
          fs.readFileString(path.join(treeDir, "apps/web/package.json")).pipe(
            Effect.tap((packageJson) => Effect.sync(() => seen.push(packageJson))),
            Effect.andThen(
              fs.writeFileString(
                path.join(treeDir, "pnpm-lock.yaml"),
                lock({ web: { react: "19.2.0" }, packages: ["react@19.2.0"] }),
              ),
            ),
            Effect.orDie,
          ),
      });
      expect(seen).toEqual([withoutClerk]);
      expect(build.lockfile).toEqual({ pruned: true, removed: 3 });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
