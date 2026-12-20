import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { buildCandidate, repoRoot } from "./candidate.ts";
import { gitOk } from "./layer.ts";

// 99 characters before branding; "Orbicient Code" pushes it past the formatter's 100.
const LONG_LINE = `export const title = describe("T3 Code", "runs coding agents on this machine for you all day", 42);\n`;
const UNFORMATTED = "export const spacing = { a:1 }\n";
// Like T3's config right after the removals: it imports a file a removal deleted.
const BROKEN_CONFIG = 'import "./infra/removed.ts";\nexport default {};\n';

describe("buildCandidate", () => {
  it.effect(
    "formats the files branding changed with the checkout's formatter and settings, and only those",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-candidate-test-" });
        const write = (file: string, body: string) =>
          fs
            .makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
            .pipe(Effect.andThen(fs.writeFileString(path.join(root, file), body)));
        const tree = path.join(root, "tree");
        yield* write(
          "tree/package.json",
          '{ "name": "fixture", "private": true, "type": "module" }\n',
        );
        yield* write("tree/vite.config.ts", BROKEN_CONFIG);
        yield* write("tree/src/title.ts", LONG_LINE);
        yield* write("tree/src/spacing.ts", UNFORMATTED);
        yield* gitOk(tree, ["init", "-q"]);
        yield* fs.symlink(
          path.join(yield* repoRoot(), "node_modules"),
          path.join(tree, "node_modules"),
        );
        const layer = path.join(root, "layer");
        yield* write(
          "layer/orbicient/layer.json",
          JSON.stringify({
            removePaths: [],
            repairable: { patches: [], files: [] },
            ownFilesDir: "orbicient/files",
            patchSeries: "orbicient/patches/series",
          }),
        );
        yield* write(
          "layer/orbicient/brand.json",
          JSON.stringify({
            copyPaths: ["src/**"],
            copyRules: [{ pattern: "T3 Code", replacement: "Orbicient Code" }],
            identity: [],
            exceptions: { paths: [".git/**", "node_modules/**"], patterns: [] },
          }),
        );
        yield* write("layer/orbicient/files/.keep", "");
        yield* write("layer/orbicient/patches/series", "");

        const build = yield* buildCandidate(tree, layer, { regenerateCatalogs: false });

        expect(build.branded.changed).toEqual(["src/title.ts"]);
        expect(yield* fs.readFileString(path.join(tree, "src/title.ts"))).toBe(
          'export const title = describe(\n  "Orbicient Code",\n  "runs coding agents on this machine for you all day",\n  42,\n);\n',
        );
        expect(yield* fs.readFileString(path.join(tree, "src/spacing.ts"))).toBe(UNFORMATTED);
        expect(yield* fs.readFileString(path.join(tree, "vite.config.ts"))).toBe(BROKEN_CONFIG);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
