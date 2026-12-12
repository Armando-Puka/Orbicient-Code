import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { ORBICIENT_HOME } from "../e2e.config.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./orbicient.ts";

const DEFINITION = `export default Orbicient.workflow("report", { version: 1, payload: Schema.Struct({}) },
  Effect.fn(function* () {
    yield* Orbicient.title("Weekly report");
  }));
`;

test(
  "A narrow window reopens the last workflow run on the first toggle",
  WEB,
  async ({ orbicient, app, browser, screen }) => {
    const definition = await runPromise(
      Effect.map(Path.Path, (path) => path.join(ORBICIENT_HOME, "workflows/report.ts")),
    );
    const workflowsOn = (on: boolean) =>
      runPromise(
        Effect.gen(function* () {
          const client = yield* rpcClient(ORBICIENT_HOME, app.baseUrl ?? "");
          yield* client["server.updateSettings"]({ patch: { workflowsEnabled: on } });
        }).pipe(Effect.scoped),
      );
    try {
      await runPromise(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* fs.makeDirectory(path.dirname(definition), { recursive: true });
          yield* fs.writeFileString(definition, DEFINITION);
        }),
      );
      await orbicient.project("demo");
      await workflowsOn(true);
      await runPromise(
        makeState(ORBICIENT_HOME).cli(["workflow", "start", "report", "--key", "one"]),
      );

      await browser.setViewport({ width: 640, height: 800 });
      await orbicient.open("/workflows");
      const run = screen.getByRole("button", /Weekly report/);
      await run.tap();
      await screen.getByRole("button", "Back to the list of runs").tap();
      await run.waitFor();
      await screen.getByRole("button", "Toggle right panel").tap();
      await app.screenshot("after-first-toggle");

      await expect(screen.getByRole("heading", "Weekly report", { exact: true })).toBeVisible();
    } finally {
      await workflowsOn(false);
      await runPromise(
        Effect.flatMap(FileSystem.FileSystem, (fs) => fs.remove(definition, { force: true })),
      );
    }
  },
);
