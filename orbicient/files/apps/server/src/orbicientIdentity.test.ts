import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import { buildTemporaryWorktreeBranchName } from "@t3tools/shared/git";
import { McpServerName } from "@t3tools/contracts/agentTools";
import { isT3McpServerName, resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { resolveServerConfig } from "./cli/config.ts";
import { renderBootServiceUnit } from "./cloud/bootService.ts";
import { AttachmentToolkit } from "./mcp/toolkits/attachment/tools.ts";
import { EnvironmentToolkit } from "./mcp/toolkits/environment/tools.ts";
import { FeedbackToolkit } from "./mcp/toolkits/feedback/tools.ts";
import { HomeWidgetToolkit } from "./mcp/toolkits/homeWidgets/tools.ts";
import { OrchestratorToolkit } from "./mcp/toolkits/orchestrator/tools.ts";
import { PreviewControlsToolkit } from "./mcp/toolkits/previewControls/tools.ts";
import { ProjectToolkit } from "./mcp/toolkits/project/tools.ts";
import { ThemeToolkit } from "./mcp/toolkits/theme/tools.ts";
import { ThreadToolkit } from "./mcp/toolkits/thread/tools.ts";
import { WorkflowToolkit } from "./mcp/toolkits/workflow/tools.ts";
import { WorktreeToolkit } from "./mcp/toolkits/worktree/tools.ts";
import { DESKTOP_RENDERER_ORIGINS } from "./httpCors.ts";
import { resolveBaseDir } from "./os-jank.ts";

const webFlags = {
  mode: Option.some("web" as const),
  port: Option.some(3773),
  host: Option.none<string>(),
  baseDir: Option.none<string>(),
  cwd: Option.none<string>(),
  devUrl: Option.none<URL>(),
  noBrowser: Option.some(true),
  bootstrapFd: Option.none<number>(),
  autoBootstrapProjectFromCwd: Option.none<boolean>(),
  logWebSocketEvents: Option.none<boolean>(),
  tailscaleServeEnabled: Option.none<boolean>(),
  tailscaleServePort: Option.none<number>(),
  lan: Option.none<boolean>(),
};

const decodeMcpServerName = Schema.decodeUnknownExit(McpServerName);

const toolNames = [
  AttachmentToolkit,
  EnvironmentToolkit,
  FeedbackToolkit,
  HomeWidgetToolkit,
  OrchestratorToolkit,
  PreviewControlsToolkit,
  ProjectToolkit,
  ThemeToolkit,
  ThreadToolkit,
  WorkflowToolkit,
  WorktreeToolkit,
].flatMap((toolkit) => Object.keys(toolkit.tools));

it.layer(NodeServices.layer)("Orbicient machine identity", (it) => {
  it.effect("the server ignores T3CODE_HOME and reads ORBICIENT_HOME", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-identity-home-" });
      const t3Home = path.join(home, "t3-home");
      const orbicientHome = path.join(home, "orbicient-home");
      const baseDirWith = (env: Record<string, string>) =>
        resolveServerConfig(webFlags, Option.none()).pipe(
          Effect.map((config) => config.baseDir),
          Effect.provide(
            Layer.mergeAll(ConfigProvider.layer(ConfigProvider.fromEnv({ env })), NetService.layer),
          ),
          Effect.provideService(HostProcess.HomeDirectory, home),
        );

      expect(yield* baseDirWith({ T3CODE_HOME: t3Home })).toBe(path.join(home, ".orbicient"));
      expect(yield* baseDirWith({ T3CODE_HOME: t3Home, ORBICIENT_HOME: orbicientHome })).toBe(
        orbicientHome,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("the default home is ~/.orbicient", () =>
    Effect.gen(function* () {
      expect(yield* resolveBaseDir(undefined)).toBe("/home/someone/.orbicient");
    }).pipe(Effect.provideService(HostProcess.HomeDirectory, "/home/someone")),
  );

  it.effect("the server refuses ~/.t3 as its data folder", () =>
    Effect.gen(function* () {
      const error = yield* resolveBaseDir("~/.t3").pipe(Effect.flip);
      assert.equal(error._tag, "T3CodeDataFolderError");
    }).pipe(Effect.provideService(HostProcess.HomeDirectory, "/home/someone")),
  );

  it("the link scheme is orbicient://", () => {
    expect(DESKTOP_RENDERER_ORIGINS).toEqual(["orbicient://app", "orbicient-dev://app"]);
  });

  it("the MCP server name is orbicient and tool ids are orbicient_*", () => {
    const reserved = (name: string) => decodeMcpServerName(name)._tag === "Failure";
    expect(reserved("orbicient")).toBe(true);
    expect(reserved("orbicient-direct")).toBe(true);
    expect(isT3McpServerName("orbicient")).toBe(true);
    expect(isT3McpServerName("orbicient-direct")).toBe(true);
    expect(resolveT3McpToolId("mcp__orbicient__orbicient_thread_read")).toBe(
      "orbicient_thread_read",
    );
    expect(toolNames).toContain("orbicient_thread_read");
    expect(toolNames.filter((name) => name.startsWith("t3_"))).toEqual([]);
  });

  it("the background service keeps the orbicient command's folder in ORBICIENT_INSTALL_BIN_DIR", () => {
    const unit = renderBootServiceUnit({
      program: ["/home/someone/.orbicient/runtime/bin/orbicient", "__service-launcher"],
      baseDir: "/home/someone/.orbicient",
      logPath: "/home/someone/.orbicient/service.log",
      unitPath: "/home/someone/.config/systemd/user/orbicient.service",
      installBinDir: "/home/someone/bin",
    });
    expect(unit).toContain("Environment=ORBICIENT_INSTALL_BIN_DIR=/home/someone/bin");
    expect(unit).not.toContain("T3CODE_INSTALL_BIN_DIR");
  });

  it("the worktree branch prefix default is orbicient/", () => {
    expect(buildTemporaryWorktreeBranchName(() => "0a1b2c3d")).toBe("orbicient/0a1b2c3d");
  });
});
