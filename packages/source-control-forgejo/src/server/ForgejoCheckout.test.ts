import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SourceControlHost from "@orbicient/source-control-core/server/SourceControlHost";
import * as TestSourceControlHost from "@orbicient/source-control-testing/TestSourceControlHost";
import { processOutput } from "@orbicient/source-control-testing/TestSourceControlHost";

import * as ForgejoCli from "./ForgejoCli.ts";
import * as ForgejoSourceControlProvider from "./ForgejoSourceControlProvider.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

it.effect("checks out with gt and keeps a stale branch and dirty files until forced", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const git = (yield* SourceControlHost.SourceControlHost).process;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-gt-checkout-" });
    const source = path.join(root, "source");
    const cwd = path.join(root, "checkout");
    yield* fs.makeDirectory(source);
    for (const args of [
      ["init", "-b", "main"],
      ["config", "user.name", "Test"],
      ["config", "user.email", "test@example.com"],
    ])
      yield* git.run({ operation: "test.setup", command: "git", cwd: source, args });
    yield* fs.writeFileString(path.join(source, "base.txt"), "base\n");
    for (const args of [
      ["add", "base.txt"],
      ["commit", "-m", "base"],
    ])
      yield* git.run({ operation: "test.setup", command: "git", cwd: source, args });
    const base = (yield* git.run({
      operation: "test.setup",
      command: "git",
      cwd: source,
      args: ["rev-parse", "HEAD"],
    })).stdout.trim();
    yield* git.run({
      operation: "test.setup",
      command: "git",
      cwd: root,
      args: ["clone", source, cwd],
    });
    yield* fs.writeFileString(path.join(source, "feature.txt"), "pull request change\n");
    for (const args of [
      ["add", "feature.txt"],
      ["commit", "-m", "feature"],
      ["update-ref", "refs/pull/42/head", "HEAD"],
    ])
      yield* git.run({ operation: "test.setup", command: "git", cwd: source, args });
    const head = (yield* git.run({
      operation: "test.setup",
      command: "git",
      cwd: source,
      args: ["rev-parse", "HEAD"],
    })).stdout.trim();
    const checkouts: Array<ReadonlyArray<string>> = [];
    const provider = yield* ForgejoSourceControlProvider.make.pipe(
      Effect.provide(
        Layer.merge(
          TestSourceControlHost.layerWithRealGit(),
          Layer.mock(ForgejoCli.ForgejoCli)({
            resolveRepository: () =>
              Effect.succeed({
                login: "work",
                repository: "reviewer/project",
                baseUrl: "https://forgejo.test",
              }),
            api: (input) => {
              assert.strictEqual(input.path, "repos/reviewer/project/pulls/42");
              return Effect.succeed(
                processOutput(
                  encodeJson({
                    number: 42,
                    title: "Checkout",
                    html_url: "https://forgejo.test/reviewer/project/pulls/42",
                    state: "open",
                    merged: false,
                    base: { ref: "main", sha: base, repo: null },
                    head: { ref: "feature", sha: head, repo: null },
                  }),
                ),
              );
            },
            // Stands in for `gt pr checkout`, which reuses an existing branch as it is.
            execute: (input) =>
              Effect.gen(function* () {
                checkouts.push(input.args);
                const run = (args: ReadonlyArray<string>) =>
                  git.run({
                    operation: "test.gt",
                    command: "git",
                    cwd: input.cwd,
                    args,
                    allowNonZeroExit: true,
                  });
                const existing = yield* run([
                  "show-ref",
                  "--verify",
                  "--quiet",
                  "refs/heads/pulls/42",
                ]);
                if (Number(existing.exitCode) === 0) yield* run(["checkout", "pulls/42"]);
                else {
                  yield* run(["fetch", source, "refs/pull/42/head"]);
                  yield* run(["checkout", "-b", "pulls/42", "FETCH_HEAD"]);
                }
                return processOutput("");
              }).pipe(Effect.orDie),
          }),
        ),
      ),
    );
    yield* provider.checkoutChangeRequest({
      cwd,
      reference: "https://forgejo.test/reviewer/project/pulls/42",
    });
    assert.strictEqual(
      (yield* git.run({
        operation: "test.verify",
        command: "git",
        cwd,
        args: ["branch", "--show-current"],
      })).stdout.trim(),
      "pulls/42",
    );
    assert.strictEqual(
      (yield* git.run({
        operation: "test.verify",
        command: "git",
        cwd,
        args: ["rev-parse", "HEAD"],
      })).stdout.trim(),
      head,
    );
    assert.strictEqual(
      yield* fs.readFileString(path.join(cwd, "feature.txt")),
      "pull request change\n",
    );
    for (const args of [
      ["checkout", "main"],
      ["branch", "-f", "pulls/42", "main"],
    ])
      yield* git.run({ operation: "test.setup", command: "git", cwd, args });
    yield* fs.writeFileString(path.join(cwd, "base.txt"), "uncommitted work\n");
    yield* provider.checkoutChangeRequest({ cwd, reference: "42" });
    assert.strictEqual(
      (yield* git.run({
        operation: "test.verify",
        command: "git",
        cwd,
        args: ["rev-parse", "HEAD"],
      })).stdout.trim(),
      base,
    );
    assert.strictEqual(yield* fs.exists(path.join(cwd, "feature.txt")), false);
    yield* provider.checkoutChangeRequest({ cwd, reference: "42", force: true });
    assert.strictEqual(
      (yield* git.run({
        operation: "test.verify",
        command: "git",
        cwd,
        args: ["rev-parse", "HEAD"],
      })).stdout.trim(),
      head,
    );
    assert.strictEqual(yield* fs.readFileString(path.join(cwd, "base.txt")), "uncommitted work\n");
    assert.strictEqual(
      yield* fs.readFileString(path.join(cwd, "feature.txt")),
      "pull request change\n",
    );
    const gtCheckout = [
      "pr",
      "checkout",
      "42",
      "--host",
      "https://forgejo.test",
      "--user",
      "work",
      "--repo",
      "reviewer/project",
    ];
    assert.deepStrictEqual(checkouts, [gtCheckout, gtCheckout, gtCheckout]);
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.merge(TestSourceControlHost.layerWithRealGit(), NodeServices.layer)),
  ),
);
