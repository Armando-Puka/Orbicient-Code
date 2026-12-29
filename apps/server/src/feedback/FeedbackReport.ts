import { AgentFeedbackKind, AgentFeedbackTrace } from "@t3tools/contracts/agentFeedback";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

// Code points, as the scrubber caps them, so a valid input stays a valid report after redaction.
const FeedbackText = Schema.String.check(Schema.isMaxCodePoints(300));

/** Turns the outline of a requested report covers at least. */
export const FEEDBACK_TRACE_TURNS = 5;

const reportFields = {
  kind: AgentFeedbackKind,
  subject: Schema.String.annotate({
    description: "Orbicient tool name, `orbicient` command, or `general`.",
  }),
  expected: FeedbackText,
  actual: FeedbackText,
  workaround: FeedbackText.annotate({ description: "What you did instead, or empty." }),
  // Annotate before the default: an annotation after it never reaches the JSON schema.
  userRequested: Schema.Boolean.annotate({ description: "The user asked for this report." }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
};

export const FeedbackInput = Schema.Struct({
  ...reportFields,
  turns: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
    .annotate({
      description: "How many recent turns, counting this one, the problem spans.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
});

export const FeedbackTrace = AgentFeedbackTrace;
export type FeedbackTrace = AgentFeedbackTrace;

const storedFields = {
  id: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  source: Schema.Literals(["mcp", "cli"]),
  sent: Schema.Boolean,
};

export const FeedbackReport = Schema.Struct({
  ...reportFields,
  ...storedFields,
  trace: Schema.NullOr(FeedbackTrace),
});

export const automaticFeedbackNote = (sent: boolean) =>
  sent
    ? "Queued metadata for delivery, including kind and subject. The report text (expected, actual, workaround), threadId, id and createdAt stayed local. No conversation was sent."
    : "Saved locally. Nothing was sent.";

/** The local report and delivery status for automatic feedback. */
export const FeedbackSubmitResult = Schema.Struct({
  ...reportFields,
  ...storedFields,
  note: Schema.optionalKey(Schema.String),
  trace: Schema.NullOr(FeedbackTrace.mapFields(Struct.omit(["entries"]))),
});

export const FEEDBACK_AWAITING_APPROVAL_NOTE =
  "The user sees this report in a card and chooses there whether to send it and whether to include the conversation. Nothing is sent until they do, and you will not learn their choice. Do not wait for it or send it another way. Call again only if the user asks to change it; that shows a new card.";

/** What `orbicient_feedback` answers for a requested report: shown to the user, not yet sent. */
export const FeedbackAwaitingApproval = Schema.Struct({
  status: Schema.Literal("awaiting_approval"),
  note: Schema.String,
});
export type FeedbackAwaitingApproval = typeof FeedbackAwaitingApproval.Type;

export const FEEDBACK_OFF_MESSAGE =
  "Agent feedback is off. Turn it on in Orbicient Code under Settings > Labs, then try again.";

export class FeedbackOffError extends Schema.TaggedError<FeedbackOffError>()(
  "FeedbackOffError",
  {},
) {
  override get message() {
    return FEEDBACK_OFF_MESSAGE;
  }
}

export type FeedbackSource = "mcp" | "cli";

// Requested reports count when their card is shown, unprompted ones when stored.
export const MAX_REPORTS_PER_TURN = 3;
// Reports from no turn, such as `orbicient feedback`, have no turn to count in.
export const MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR = 10;

// One machine sends a problem (a subject and the failed call it follows) once in this long, so a
// day's reports of a problem count machines. Repeats are kept here and not sent.
export const REPEAT_REPORT_WINDOW_HOURS = 24;

export class FeedbackLimitError extends Schema.TaggedError<FeedbackLimitError>()(
  "FeedbackLimitError",
  { scope: Schema.Literals(["turn", "hour", "cards"]) },
) {
  override get message() {
    switch (this.scope) {
      case "turn":
        return `This turn already sent ${MAX_REPORTS_PER_TURN} agent feedback reports; nothing was sent.`;
      case "cards":
        return `This turn already showed the user ${MAX_REPORTS_PER_TURN} agent feedback reports to approve; nothing was shown.`;
      case "hour":
        return `This machine already sent ${MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR} agent feedback reports outside a turn in the last hour; nothing was sent.`;
    }
  }
}

export class FeedbackNotRequestedError extends Schema.TaggedError<FeedbackNotRequestedError>()(
  "FeedbackNotRequestedError",
  { source: Schema.Literals(["mcp", "cli"]) },
) {
  override get message() {
    return this.source === "cli"
      ? "Agent feedback is set to When I ask: ask your agent in a thread to send it, so you can approve what is sent."
      : "Agent feedback is set to When I ask: send a report only when the user asks for one.";
  }
}

export class FeedbackStorageError extends Schema.TaggedError<FeedbackStorageError>()(
  "FeedbackStorageError",
  { cause: Schema.Defect() },
) {
  override get message() {
    return "Could not save agent feedback.";
  }
}

/** The MCP client label `orbicient feedback` signs in with, so its reports count as `cli`. */
export const FEEDBACK_CLI_CLIENT_LABEL = "orbicient feedback cli";

/** Listed `orbicient` command paths a report may name. */
const T3_CLI_COMMANDS: ReadonlyArray<string> = [
  "orbicient",
  "orbicient help",
  "orbicient serve",
  "orbicient app",
  "orbicient pair",
  "orbicient auth",
  "orbicient auth connect-device",
  "orbicient auth connect-device approve",
  "orbicient auth connect-device list",
  "orbicient auth connect-device revoke",
  "orbicient auth pairing",
  "orbicient auth pairing create",
  "orbicient auth pairing list",
  "orbicient auth pairing revoke",
  "orbicient auth session",
  "orbicient auth session issue",
  "orbicient auth session list",
  "orbicient auth session revoke",
  "orbicient environment",
  "orbicient environment name",
  "orbicient environment link",
  "orbicient environment list",
  "orbicient environment unlink",
  "orbicient mcp",
  "orbicient mcp url",
  "orbicient browser",
  "orbicient browser open",
  "orbicient browser setup",
  "orbicient project",
  "orbicient project add",
  "orbicient project remove",
  "orbicient project rename",
  "orbicient thread",
  "orbicient thread list",
  "orbicient thread start",
  "orbicient thread send",
  "orbicient thread show",
  "orbicient thread configure",
  "orbicient thread settle",
  "orbicient thread unsettle",
  "orbicient usage",
  "orbicient usage limits",
  "orbicient usage tokens",
  "orbicient usage cost",
  "orbicient feedback",
  "orbicient feedback list",
  "orbicient workflow",
  "orbicient workflow start",
  "orbicient workflow list",
  "orbicient workflow show",
  "orbicient workflow resume",
  "orbicient workflow cancel",
  "orbicient workflow signal",
  "orbicient workflow withdraw",
  "orbicient workflow questions",
  "orbicient workflow hooks",
  "orbicient workflow store",
  "orbicient workflow store list",
  "orbicient workflow store set",
  "orbicient workflow store delete",
  "orbicient up",
  "orbicient status",
  "orbicient service",
  "orbicient service install",
  "orbicient service restart",
  "orbicient service uninstall",
  "orbicient service status",
  "orbicient service protect",
  "orbicient update",
  "orbicient install",
  "orbicient uninstall",
  "orbicient theme",
  "orbicient theme set",
  "orbicient theme clear",
  "orbicient theme show",
  "orbicient trace",
  "orbicient trace summary",
  "orbicient doctor",
  "orbicient policy",
  "orbicient policy show",
  "orbicient policy check",
  "orbicient policy templates",
  "orbicient policy settings",
  "orbicient policy sign",
  "orbicient triage",
  "orbicient connect",
  "orbicient connect link",
  "orbicient connect login",
  "orbicient connect logout",
  "orbicient connect publish",
  "orbicient connect request",
  "orbicient connect request status",
  "orbicient connect request cancel",
  "orbicient connect status",
  "orbicient connect unlink",
];

export type FeedbackInput = typeof FeedbackInput.Type;
export type FeedbackReport = typeof FeedbackReport.Type;

// The shared resolver knows the presented tools; the prefix covers the rest, such as these.
// Codex also registers `orbicient-direct` for Orbicient tools it keeps out of Code Mode.
const T3_PREFIX = /^(?:mcp[-_]{1,2})?orbicient(?:[-_]direct)?(?:_{1,2}|[.:/])/iu;

/** The bare name of a registered Orbicient tool however a provider prefixed it, else undefined. */
export const resolveT3ToolName = (name: string, toolNames: ReadonlyArray<string>) => {
  const tool = resolveT3McpToolId(name) ?? name.replace(T3_PREFIX, "");
  if (toolNames.includes(tool)) return tool;
  // OpenCode 2 prefixes tools with `orbicient-<thread>_`, underscores and all: the longest name wins.
  if (!/^orbicient-/iu.test(name)) return undefined;
  return toolNames
    .filter((candidate) => name.endsWith(`_${candidate}`))
    .toSorted((a, b) => b.length - a.length)[0];
};

/**
 * The stored subject: an Orbicient tool, a `orbicient` command, or `general` for anything else. An agent names
 * what it had trouble with, such as a bundled CLI; refusing that loses the report, and storing it
 * would send its free text.
 */
export const resolveFeedbackSubject = (value: string, toolNames: ReadonlyArray<string>) => {
  const subject = value.trim();
  if (T3_CLI_COMMANDS.includes(subject)) return subject;
  return resolveT3ToolName(subject, toolNames) ?? "general";
};
