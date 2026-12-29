import type { AgentMcpServer } from "@t3tools/contracts/agentTools";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/**
 * T3 listed the MCP servers named in other agents' config files. Orbicient never opens another
 * tool's config, so the list is always empty.
 */
export class AgentMcpServers extends Context.Service<
  AgentMcpServers,
  {
    readonly list: Effect.Effect<{ readonly servers: ReadonlyArray<AgentMcpServer> }>;
  }
>()("t3/mcp/AgentMcpServers") {}

export const layer = Layer.succeed(
  AgentMcpServers,
  AgentMcpServers.of({ list: Effect.succeed({ servers: [] }) }),
);
