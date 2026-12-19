import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as AgentSessionScanner from "./AgentSessionScanner.ts";

it.effect("finds no sessions, even beside other agents' session folders", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "agent-session-home-" });
    const workspace = path.join(home, "workspace");
    yield* fs.makeDirectory(workspace, { recursive: true });
    const claudeProject = path.join(home, ".claude", "projects", workspace.replaceAll("/", "-"));
    yield* fs.makeDirectory(claudeProject, { recursive: true });
    yield* fs.writeFileString(
      path.join(claudeProject, "session.jsonl"),
      `${JSON.stringify({ type: "user", cwd: workspace, message: { content: "hello" } })}\n`,
    );
    const scanner = yield* AgentSessionScanner.AgentSessionScanner.pipe(
      Effect.provide(AgentSessionScanner.layer),
    );
    const result = yield* scanner.scan.pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
    );
    expect(result.candidates).toEqual([]);
    expect(yield* Stream.runCollect(scanner.recentThreads(workspace))).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
