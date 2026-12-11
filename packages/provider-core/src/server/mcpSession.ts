import type {
  EnvironmentId,
  ProviderInstanceId,
  ResolvedMcpServer,
  ThreadId,
} from "@orbicient/contracts";
import type * as Effect from "effect/Effect";

/**
 * Sent by MCP clients that cannot defer tools themselves. `"deferred"` lists a core set plus
 * `tool_search` (for clients that reload on `notifications/tools/list_changed`); `"deferred-proxy"`
 * keeps a fixed core set plus `tool_search` (with schemas) and `tool_call` (for clients that
 * freeze their toolbox per turn).
 */
export const MCP_TOOL_EXPOSURE_HEADER = "orbicient-tool-exposure";

/** The app's own MCP server, under the name every provider session registers it. */
export const APP_MCP_SERVER_NAME = "orbicient";

export type McpToolExposureMode = "deferred" | "deferred-proxy";

/** Models reject a function name over 64 characters, which can fail the whole request. */
const PROVIDER_TOOL_NAME_MAX_CHARS = 64;

/**
 * Sent for an agent whose prefix leaves a tool name less than 64 characters: the longest tool
 * name it can take. The server leaves longer tools out of that session's list.
 */
export const MCP_TOOL_NAME_LIMIT_HEADER = "orbicient-tool-name-limit";
/** Carries the limit to the stdio bridge, which sends it as the header. */
export const MCP_TOOL_NAME_LIMIT_ENV = "ORBICIENT_ACP_MCP_TOOL_NAME_LIMIT";

export function parseMcpToolNameLimit(value: string | undefined): number | undefined {
  const trimmed = value?.trim() ?? "";
  if (!/^[1-9][0-9]*$/.test(trimmed)) return undefined;
  return Number(trimmed);
}

export const fitsMcpToolNameLimit = (name: string, limit: number | undefined): boolean =>
  limit === undefined || name.length <= limit;

/** Hermes names an MCP tool `mcp__editor_<server, other characters as _>_<8 hex>__<tool>`. */
export function hermesMcpToolNameLimit(serverName: string): number {
  const prefix = `mcp__editor_${serverName.replace(/[^A-Za-z0-9]/g, "_")}_00000000__`;
  return PROVIDER_TOOL_NAME_MAX_CHARS - prefix.length;
}

export function parseMcpToolExposureMode(
  value: string | undefined,
): McpToolExposureMode | undefined {
  const trimmed = value?.trim();
  return trimmed === "deferred" || trimmed === "deferred-proxy" ? trimmed : undefined;
}

/**
 * The user's tools for one thread, resolved from settings and the thread's overrides when the
 * session is prepared. Adapters add the servers next to `orbicient` and hide
 * the skills where their provider can.
 */
export interface McpProviderSessionTools {
  /** Enabled servers with secrets materialized, sorted by name. */
  readonly servers: ReadonlyArray<ResolvedMcpServer>;
  /** Skill names hidden from the agent, sorted. */
  readonly disabledSkills: ReadonlyArray<string>;
  /**
   * Changes whenever `servers` or `disabledSkills` do, without exposing a
   * secret. Adapters compare it to decide when a live process is stale.
   */
  readonly fingerprint: string;
}

export const EMPTY_MCP_PROVIDER_SESSION_TOOLS: McpProviderSessionTools = {
  servers: [],
  disabledSkills: [],
  fingerprint: "",
};

export interface McpProviderSessionConfig {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly endpoint: string;
  readonly authorizationHeader: string;
  /** Omit preview_* instructions when the user withholds agent browser access. */
  readonly browserToolsAvailable: boolean;
  readonly capabilities?: ReadonlySet<string>;
  readonly agentDeviceEnvironment?: Readonly<Record<string, string>>;
  /** True while a delegated task this thread started will wake it with its result. */
  readonly hasPendingWake?: Effect.Effect<boolean>;
  /** The user's servers and skill switches; absent means none. */
  readonly tools?: McpProviderSessionTools;
}

export function withAgentDeviceEnvironment(
  base: NodeJS.ProcessEnv,
  config: Pick<McpProviderSessionConfig, "agentDeviceEnvironment"> | undefined,
): NodeJS.ProcessEnv {
  const extra = config?.agentDeviceEnvironment;
  if (!extra) return base;
  const separator = extra.PATH_SEPARATOR ?? ":";
  const basePath = base.PATH ?? base.Path;
  const { PATH: shimDir, PATH_SEPARATOR: _separator, ...rest } = extra;
  return {
    ...base,
    ...rest,
    ...(shimDir ? { PATH: basePath ? `${shimDir}${separator}${basePath}` : shimDir } : {}),
  };
}
