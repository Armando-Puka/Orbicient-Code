import {
  forkSession,
  getSessionInfo,
  getSessionMessages,
  getSubagentMessages,
} from "@anthropic-ai/claude-agent-sdk";
import * as Schema from "effect/Schema";

// Bundled import.meta.main is always true; imports must have no side effects.
const decodeHistoryOptions = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      dir: Schema.optionalKey(Schema.String),
      agentId: Schema.optionalKey(Schema.String),
      limit: Schema.optionalKey(Schema.Number),
      includeSystemMessages: Schema.optionalKey(Schema.Boolean),
      upToMessageId: Schema.optionalKey(Schema.String),
    }),
  ),
);

export type ClaudeTranscriptState = "conversation" | "empty" | "missing";

/** Whether Claude can resume a session: its transcript holds a conversation, only bookkeeping, or nothing. */
export async function readClaudeTranscriptState(
  sessionId: string,
  dir: string,
): Promise<ClaudeTranscriptState> {
  // Without a project folder Claude's SDK searches every project, so the session counts as missing.
  if (dir.length === 0) return "missing";
  const messages = await getSessionMessages(sessionId, { dir, limit: 1 });
  if (messages.length > 0) return "conversation";
  // A transcript that never saved a message still yields a summary from its last prompt.
  const info = await getSessionInfo(sessionId, { dir });
  return info === undefined ? "missing" : "empty";
}

/** A subagent's messages from its own transcript; without a project folder nothing is read, as the SDK would search every project. */
async function readClaudeSubagentMessages(
  sessionId: string,
  options: { readonly dir?: string; readonly agentId?: string; readonly limit?: number },
) {
  if (!options.dir || !options.agentId) return [];
  return getSubagentMessages(sessionId, options.agentId, {
    dir: options.dir,
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  });
}

export async function runClaudeHistoryWorker(
  method: string | undefined,
  sessionId: string | undefined,
  rawOptions: string | undefined,
): Promise<void> {
  const options = decodeHistoryOptions(rawOptions ?? "{}");
  if (!sessionId) throw new Error("Claude history session id is required.");
  const result =
    method === "getSessionMessages"
      ? await getSessionMessages(sessionId, options)
      : method === "transcriptState"
        ? await readClaudeTranscriptState(sessionId, options.dir ?? "")
        : method === "getSubagentMessages"
          ? await readClaudeSubagentMessages(sessionId, options)
          : method === "forkSession"
            ? await forkSession(sessionId, options).then(async (forked) => {
                const headMessageId = await getSessionMessages(forked.sessionId, options)
                  .then((messages) => messages.at(-1)?.uuid)
                  .catch(() => undefined);
                return headMessageId === undefined ? forked : { ...forked, headMessageId };
              })
            : (() => {
                throw new Error("Unknown Claude history operation.");
              })();
  process.stdout.write(JSON.stringify(result));
}
