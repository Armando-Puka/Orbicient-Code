import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  classifyPath,
  prepareSync,
  projectText,
  reviewReasons,
  toLocalPath,
} from "./upstream-sync.ts";

describe("upstream sync", () => {
  it("keeps the existing mobile client and excludes the separate client and hosted services", () => {
    expect(classifyPath("apps/mobile/src/sidebar.tsx")).toBeUndefined();
    for (const path of [
      "apps/mobile-nitro/src/new.ts",
      "infra/app.ts",
      "apps/server/src/cloud/HostEnrollment.ts",
      "apps/mobile/src/features/cloud/SignIn.tsx",
    ]) {
      expect(classifyPath(path)).toBe("excluded");
    }
    expect(toLocalPath("apps/server/src/cloud/bootService.ts")).toBe(
      "apps/server/src/service/bootService.ts",
    );
  });
  it("does not accept path escapes, build instructions or permission changes as ordinary source", () => {
    for (const path of [
      "apps/web/../../.git/config",
      "apps/web/.GIT/config",
      "apps/web/a\\b",
      "/tmp/file",
      "apps/web/src/.env",
      "apps/web/package.json",
      "scripts/forbidden-patterns-check.ts",
      "apps/mobile/app.config.ts",
      "apps/web/src/auth/handler.ts",
    ]) {
      expect(classifyPath(path)).toBeDefined();
    }
  });
  it("renames only known identities, leaving origins and persisted keys for explicit review", () => {
    expect(projectText('import { T3ProjectFile } from "@t3tools/contracts"; // T3 Code')).toBe(
      'import { OrbicientProjectFile } from "@orbicient/contracts"; // Orbicient Code',
    );
    expect(projectText('"t3code:cloud-auth" https://t3.codes')).toBe(
      '"t3code:cloud-auth" https://t3.codes',
    );
  });
  it("holds back a new origin even on an existing line, including network paths and host literals", () => {
    const before = 'const host = "https://safe.example/a"';
    for (const url of [
      "https://safe.example.evil.net/",
      "wss://socket.example",
      "https://safe.example:8443/",
      "//new.example/path",
      "https://user@new.example/path",
      "collector.example.org",
      "https://${host}/v1",
    ]) {
      expect(
        reviewReasons("apps/mobile/src/a.ts", before, 'const host = "' + url + '"').length,
      ).toBeGreaterThan(0);
    }
    expect(reviewReasons("apps/mobile/src/a.ts", before, before + " + suffix")).toContain(
      "network",
    );
    expect(reviewReasons("apps/web/src/view.ts", "a", "b")).toEqual([]);
  });
  it("checks clean merges and new files for removed behavior before any brand rewrite", () => {
    for (const line of [
      'import "@sentry/react"',
      'readFile(".claude.json")',
      'connect("https://relay.t3.codes")',
      "posthog.capture(event)",
      'import "koffi"',
      "const token = process.env.CLAUDE_CONFIG_DIR",
      "fetch(endpoint)",
      'import "./cloud/HostEnrollment"',
    ]) {
      expect(reviewReasons("apps/server/src/ordinary.ts", "", line).length).toBeGreaterThan(0);
    }
  });
});

it.layer(NodeServices.layer)("upstream patch", (it) => {
  it.effect(
    "rebases a source fix while preserving a local guard and withholding unreviewed files",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const root = yield* fs.makeTempDirectoryScoped();
        const dir = path.join(root, "apps/mobile/src");
        yield* fs.makeDirectory(dir, { recursive: true });
        const run = (...args: string[]) =>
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
              { cwd: root },
            ),
          );
        const write = (file: string, body: string) =>
          fs.writeFileString(path.join(dir, file), body);
        const shared =
          'import { tool } from "@t3tools/contracts";\nconst keep = true;\nconst a = 1;\nconst b = 2;\nconst count = 1;\n';
        yield* run("init", "-b", "main");
        yield* write("view.ts", shared);
        yield* write("removed.ts", "old\n");
        yield* run("add", ".");
        yield* run("commit", "-m", "base");
        yield* run("switch", "-c", "updates");
        yield* write("view.ts", shared.replace("count = 1", "count = 2"));
        yield* write("removed.ts", "updated\n");
        yield* write("new.ts", 'fetch("https://new.example.org")\n');
        yield* write("conflict.ts", "upstream\n");
        yield* write("already.ts", "// T3 Code\n");
        yield* run("add", ".");
        yield* run("commit", "-m", "update");
        yield* run("switch", "main");
        const local = projectText(shared).replace("keep = true", "keep = false");
        yield* write("view.ts", local);
        yield* write("conflict.ts", "local\n");
        yield* write("already.ts", "// Orbicient Code\n");
        yield* fs.remove(path.join(dir, "removed.ts"));
        yield* run("add", "-A");
        yield* run("commit", "-m", "fork");
        const result = yield* Effect.acquireRelease(prepareSync(root, "", "updates"), (r) =>
          fs.remove(r.output, { recursive: true }).pipe(Effect.orDie),
        );
        expect(result.blocked).toBe(true);
        expect(result.counts).toEqual({
          candidate: 1,
          unchanged: 1,
          "removed-locally": 1,
          "added-both": 1,
          review: 1,
        });
        expect(yield* run("status", "--porcelain")).toBe("");
        const patch = path.join(result.output, "review.patch");
        yield* run("apply", "--check", "-p2", patch);
        yield* run("apply", "-p2", patch);
        expect(yield* fs.readFileString(path.join(dir, "view.ts"))).toBe(
          local.replace("count = 1", "count = 2"),
        );
        expect((yield* run("diff", "--name-only")).trim()).toBe("apps/mobile/src/view.ts");
        expect(yield* fs.exists(path.join(dir, "new.ts"))).toBe(false);
      }),
  );
});
