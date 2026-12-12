import { resolveSettings, type SettingSource } from "@anthropic-ai/claude-agent-sdk";
import type { ClaudeSettings } from "@orbicient/contracts";
import * as Effect from "effect/Effect";
import { tokenizeCliArgs } from "@orbicient/shared/cliArgs";

/**
 * Whether an instance runs Claude with a home other than the server's own. Claude's SDK resolves
 * user settings only from the server's home, so a custom home's user settings are out of reach.
 */
export function claudeUsesCustomHome(
  config: Pick<ClaudeSettings, "homePath">,
  environment: NodeJS.ProcessEnv,
  hostEnvironment: NodeJS.ProcessEnv,
): boolean {
  return (
    config.homePath.trim().length > 0 ||
    environment.CLAUDE_CONFIG_DIR !== hostEnvironment.CLAUDE_CONFIG_DIR
  );
}

/**
 * Claude Code's settings as its own SDK resolves them; Orbicient never opens Claude's settings files.
 * Undefined when the SDK cannot resolve them.
 */
export const resolveClaudeEffectiveSettings = (input: {
  readonly cwd?: string | undefined;
  readonly customHome: boolean;
  readonly sources?: ReadonlyArray<SettingSource>;
}) => {
  const sources = input.sources ?? ["user", "project", "local"];
  return Effect.promise(() =>
    resolveSettings({
      ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
      settingSources: input.customHome
        ? sources.filter((source) => source !== "user")
        : [...sources],
    }).catch(() => undefined),
  );
};

/** The host of an `ANTHROPIC_BASE_URL` that is not Anthropic's own API. */
export function customClaudeApiEndpointHost(baseUrl: string | undefined): string | undefined {
  const endpoint = URL.parse(baseUrl?.trim() ?? "");
  return endpoint !== null &&
    (endpoint.protocol === "http:" || endpoint.protocol === "https:") &&
    endpoint.hostname !== "" &&
    endpoint.hostname !== "api.anthropic.com"
    ? endpoint.hostname
    : undefined;
}

// Claude's --add-dir is repeatable and variadic; parseCliArgs keeps only one value.
export function claudeLaunchArgDirectories(launchArgs?: string): ReadonlyArray<string> {
  const directories: string[] = [];
  let collecting = false;
  for (const token of tokenizeCliArgs(launchArgs)) {
    if (token === "--") break;
    if (token === "--add-dir") {
      collecting = true;
    } else if (token.startsWith("--add-dir=")) {
      directories.push(token.slice("--add-dir=".length));
      collecting = false;
    } else if (token.startsWith("-")) {
      collecting = false;
    } else if (collecting) {
      directories.push(token);
    }
  }
  return directories;
}

// The Claude CLI takes the next token as this flag's value even when it starts with `--`.
export const claudeLaunchArgParseOptions = { valueFlags: ["append-system-prompt"] };

// Claude's --plugin-dir is repeatable; parseCliArgs keeps only the last one.
export function claudeLaunchArgPluginDirectories(launchArgs?: string): ReadonlyArray<string> {
  const tokens = tokenizeCliArgs(launchArgs);
  const directories: string[] = [];
  for (let index = 0; index < tokens.length && tokens[index] !== "--"; index++) {
    const token = tokens[index]!;
    if (!token.startsWith("--") || token.includes("=")) {
      if (token.startsWith("--plugin-dir=")) directories.push(token.slice("--plugin-dir=".length));
      continue;
    }
    const next = tokens[index + 1];
    const takesNext =
      next !== undefined &&
      (!next.startsWith("--") || claudeLaunchArgParseOptions.valueFlags.includes(token.slice(2)));
    if (!takesNext) continue;
    if (token === "--plugin-dir") directories.push(next);
    index++;
  }
  return directories;
}
