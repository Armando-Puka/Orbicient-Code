// T3 ships `mcp url` inside its hosted-tunnel commands. Orbicient leaves those out, so the command
// lives here and prints only this server's own address.
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as CliError from "effect/cli/CliError";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "./config.ts";
import { printJson } from "./thread.ts";

const LIVE_SERVER_TIMEOUT = Duration.seconds(5);

const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Emit JSON instead of human-readable output."),
  Flag.withDefault(false),
);

const mcpUrlCommand = Command.make("url", {
  ...projectLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Print the MCP URL of the running server on this machine."),
  Command.withHandler(
    Effect.fn("cli.mcp.url")(function* (flags) {
      const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
        quietLogs: true,
        prepareDirectories: false,
      });
      const running = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath).pipe(
        Effect.provideService(References.MinimumLogLevel, "None"),
      );
      if (Option.isNone(running)) {
        return yield* new CliError.UserError({
          cause: "server-not-running",
          userMessage: `No running Orbicient Code server uses ${config.baseDir}. Start Orbicient Code, then retry.`,
        });
      }
      const { origin } = running.value;
      const client = yield* HttpApiClient.group(EnvironmentHttpApi, {
        group: "metadata",
        httpClient: yield* HttpClient.HttpClient,
        baseUrl: origin,
      });
      yield* client.descriptor().pipe(
        Effect.timeout(LIVE_SERVER_TIMEOUT),
        Effect.scoped,
        Effect.mapError(
          (cause) =>
            new CliError.UserError({
              cause,
              userMessage: "Could not reach the running Orbicient Code server.",
            }),
        ),
      );
      const local = new URL(origin);
      const loopback = isLocalLoopbackHost(local.hostname);
      if (local.protocol !== "https:" && !loopback) {
        return yield* new CliError.UserError({
          cause: "no-mcp-url",
          userMessage: "MCP sign-in requires HTTPS or localhost.",
        });
      }
      if (loopback) yield* Console.error("Only agents on this machine can reach this URL.");
      const url = `${local.origin}/mcp`;
      yield* flags.json ? printJson({ url, connect: false }) : Console.log(url);
    }),
  ),
);

export const mcpCommand = Command.make("mcp").pipe(
  Command.withDescription("Connect outside agents to this environment over MCP."),
  Command.withSubcommands([mcpUrlCommand]),
);
