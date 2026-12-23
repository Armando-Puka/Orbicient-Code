import {
  ThreadId,
  TurnEffortId,
  type ModelSelection,
  type OrchestrationV2Run,
  type TurnEffort,
  type TurnTokenUsage,
  type ServerProviderModel,
} from "@t3tools/contracts";
import {
  autoChatSelection,
  draftModelPickMatchesThread,
  getModelSelectionStringOptionValue,
  isClaudeUltrathinkPrompt,
} from "@t3tools/shared/model";
import { isReasoningSelect, selectableProviderOptionChoices } from "./modelTraits.ts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import type { ThreadStructure } from "./state/models.ts";
import { formatSelectedEffort } from "./state/threadExecution.ts";

const Effort = Schema.Literals(["low", "medium", "high", "xhigh"]);
const isEffort = Schema.is(Effort);
const Reason = Schema.Literals([
  "lookup",
  "explain",
  "work",
  "complex",
  "continue",
  "taste",
  "retry",
  "raise",
  "lower",
  "uncertain",
]);
const Rating = Schema.Literals(["less", "right", "more"]);
const Counts = Schema.Struct({
  input: Schema.Number,
  cached: Schema.optionalKey(Schema.Number),
  written: Schema.optionalKey(Schema.Number),
  output: Schema.Number,
  reasoning: Schema.optionalKey(Schema.Number),
});
const CacheCheck = Schema.Struct({
  input: Schema.Number,
  cached: Schema.Number,
  outcome: Schema.optionalKey(Schema.Literals(["reused", "low", "changed"])),
});
const Observation = Schema.Struct({
  run: Schema.String,
  thread: ThreadId,
  ordinal: Schema.Number,
  at: Schema.Number,
  model: Schema.String,
  reportedModel: Schema.optionalKey(Schema.String),
  selected: Schema.NullOr(Schema.String),
  instance: Schema.optionalKey(Schema.String),
  manualModel: Schema.optionalKey(Schema.String),
  applied: Schema.optionalKey(Effort),
  singleTurn: Schema.optionalKey(Schema.Literal(true)),
  baseline: Schema.optionalKey(Effort),
  suggested: Schema.NullOr(Effort),
  reason: Reason,
  state: Schema.Literals([
    "active",
    "completed",
    "failed",
    "interrupted",
    "cancelled",
    "rolled_back",
  ]),
  usage: Schema.optionalKey(Counts),
  cache: Schema.optionalKey(CacheCheck),
  cacheReset: Schema.optionalKey(Schema.Literal(true)),
  rating: Schema.optionalKey(Rating),
  response: Schema.optionalKey(Schema.Literals(["taste", "retry", "raise", "lower"])),
});
export const ShadowHistory = Schema.Union([Schema.Literal(false), Schema.Array(Observation)]);
export type ShadowHistory = typeof ShadowHistory.Type;
export type ShadowObservation = typeof Observation.Type;
export type ShadowRating = typeof Rating.Type;

function feedback(text: string): ShadowObservation["response"] {
  if (
    /\b(increase|raise|bump|turn up|more|higher) (?:the |your )?(?:reasoning|effort)\b|\bthink (?:harder|more deeply)\b/.test(
      text,
    )
  )
    return "raise";
  if (/\b(decrease|reduce|lower|turn down|less) (?:the |your )?(?:reasoning|effort)\b/.test(text))
    return "lower";
  if (
    /\bstill (?:doesn't|does not|won't|not working|fails?|failing|broken|crash\w*)\b|\b(?:same (?:bug|error|failure)|didn't (?:work|fix)|try again|broke again)\b/.test(
      text,
    )
  )
    return "retry";
  if (
    /\b(?:i (?:don't|do not|didn't) like|i (?:liked|preferred) (?:it|the)|look(?:s|ed)? better|better (?:before|when you)|too (?:cluttered|busy)|go back to the (?:previous|old) (?:design|layout))\b/.test(
      text,
    )
  )
    return "taste";
}

const shortSummary =
  /^(?:(?:can|could) you )?(?:please )?(?:(?:give me )?a (?:quick|short|brief) summary|summarize (?:that|this|it|the (?:above|last answer))|tl;?dr)[.!?]?$/;

function classify(text: string, attached: boolean, followUp: boolean): ShadowObservation["reason"] {
  if (
    /\b(?:data loss|race condition|deadlock|corrupt\w*|rollback|production database|privilege escalation|migrat\w*|security audit|complex (?:new )?(?:feature|implementation|refactor|system|project)|distributed system|backward[s]? compatibilit\w*|across (?:multiple|all) (?:files|services|packages|platforms)|end[- ]to[- ]end implementation)\b/.test(
      text,
    )
  )
    return "complex";
  const signal = feedback(text);
  if (signal === "raise" || signal === "retry") return signal;
  const substantial = attached || text.length > 1200;
  if (followUp && substantial) return "work";
  if (signal) return signal;
  if (
    /^(?:sounds good|that sounds (?:really )?(?:good|great)|yes|ok(?:ay)?|sure|please (?:do|proceed|continue)|great|perfect|i approve|let's|go ahead|proceed|keep going|carry on|continue|do (?:it|that|those)|we (?:can )?go (?:for|with)|start (?:it|with))\b/.test(
      text,
    ) &&
    text.length < 160
  )
    return "continue";
  if (
    /\b(?:implement\w*|build|develop|integrate|debug|troubleshoot|optimize|prototype|set up|new feature|make (?:a|an|the|me)|come up with (?:a|an|the) (?:plan|solution)|investigate|deploy|refactor|redesign|release|delete|fix|update|install|review|add|write|remove|create|run|test|change|modify|ship|port|rewrite the (?:app|module|code)|make (?:it|this|that) work|do (?:it|that|this)|apply (?:it|the plan)|design|architect\w*)\b/.test(
      text,
    )
  )
    return "work";
  if (
    /\b(?:production|authentication|permissions?|credentials|payments?|database|data integrity|privacy|security|decrypt|deployment|dependencies|multi[- ]?step|across|trade-?offs?)\b/.test(
      text,
    )
  )
    return followUp ? "work" : "uncertain";
  if (followUp && shortSummary.test(text)) return "lookup";
  if (
    substantial ||
    (/\b(?:this|that|it|these|those|previous|above|our|my|here)\b/.test(text) && text.length < 180)
  )
    return "uncertain";
  if (
    text.length < 180 &&
    !/\b(?:why|compare|explain|strategy|design|best way)\b/.test(text) &&
    /^(?:what (?:is|does|are)|where (?:is|are)|when (?:is|was)|define|translate|rephrase|rewrite|summarize|how (?:do i|to)|did you|is (?:it|the))\b/.test(
      text,
    )
  )
    return "lookup";
  if (
    /\b(?:explain|brainstorm|ideas|suggestions|opinions|compare|proposal|thoughts)\b|^(?:why|how|what|can you tell me)\b/.test(
      text,
    )
  )
    return "explain";
  return "uncertain";
}

function suggest(
  reason: ShadowObservation["reason"],
  selected: string | null,
  previous?: ShadowObservation,
): ShadowObservation["suggested"] {
  const current = isEffort(selected) ? selected : null;
  switch (reason) {
    case "lookup":
      return "low";
    case "explain":
      return "medium";
    case "work":
      return current === "xhigh" ? "xhigh" : "high";
    case "complex":
      return "xhigh";
    case "raise":
      return current === "low" ? "medium" : current === "medium" ? "high" : "xhigh";
    case "lower":
      return current === "xhigh" ? "high" : current === "high" ? "medium" : current ? "low" : null;
    case "retry":
      return previous?.reason === "retry" || previous?.state === "failed" || current === "xhigh"
        ? "xhigh"
        : "high";
    case "continue":
      return previous?.suggested === "xhigh" || current === "xhigh" ? "xhigh" : "high";
    case "taste":
    case "uncertain":
      return current;
  }
}

const levels = Effort.literals;
const isTurnId = Schema.is(TurnEffortId);

function predict(
  reason: ShadowObservation["reason"],
  selected: string | null,
  previous: ShadowObservation | undefined,
  history: readonly ShadowObservation[],
  instance: string,
  model: string,
): Pick<ShadowObservation, "suggested" | "baseline"> {
  const baseline = suggest(reason, selected, previous);
  if (!baseline || (reason !== "lookup" && reason !== "explain" && reason !== "work")) {
    return { suggested: baseline };
  }
  // Only ratings of comparable tasks count. A rating describes the displayed
  // suggestion, so repeated "just right" votes cannot ratchet the level up.
  const votes: number[] = [];
  for (const row of history) {
    if (
      !row.rating ||
      !row.suggested ||
      row.reason !== reason ||
      (row.instance && row.instance !== instance) ||
      (row.manualModel ?? row.model) !== model ||
      row.state === "rolled_back"
    )
      continue;
    const delta = row.rating === "more" ? 1 : row.rating === "less" ? -1 : 0;
    votes.push(Math.min(levels.length - 1, Math.max(0, levels.indexOf(row.suggested) + delta)));
    if (votes.length === 5) break;
  }
  if (!votes.length) return { suggested: baseline };
  const average = votes.reduce((sum, vote) => sum + vote, 0) / votes.length;
  const floor = reason === "work" ? levels.indexOf(baseline) : 0;
  const suggested = levels[Math.max(floor, Math.round(average))]!;
  return suggested === baseline ? { suggested } : { baseline, suggested };
}

function control(model: ServerProviderModel | undefined) {
  const controls = model?.capabilities?.optionDescriptors?.filter(isReasoningSelect);
  if (controls?.length !== 1 || controls[0]?.role === "mode") return;
  const descriptor = controls[0];
  if (!descriptor || !isTurnId(descriptor.id)) return;
  const choices = selectableProviderOptionChoices(descriptor).map((choice) => choice.id);
  return {
    id: descriptor.id,
    choices,
    canRaise: choices.includes("high") || choices.includes("xhigh"),
  };
}

export function supportsAutoEffort(model: ServerProviderModel | undefined) {
  return (
    model?.supportsEffortUpdates === true &&
    !model.isLegacy &&
    !model.isCustom &&
    control(model)?.canRaise === true
  );
}

export function offersQuickEffort(
  model: ServerProviderModel,
  primary: ServerProviderModel | undefined,
) {
  const target = control(model);
  const source = control(primary);
  return (
    supportsAutoEffort(model) &&
    primary &&
    model.slug !== primary.slug &&
    model.subProvider === primary.subProvider &&
    target?.choices.includes("low") &&
    source?.canRaise &&
    target.id === source.id
  );
}

function compatibleOptions(selection: ModelSelection, target: ServerProviderModel, id: string) {
  return (selection.options ?? []).every(
    (o) =>
      o.id === id ||
      target.capabilities?.optionDescriptors?.some(
        (d) =>
          d.id === o.id &&
          (d.type === "boolean"
            ? typeof o.value === "boolean"
            : d.options.some((c) => c.id === o.value)),
      ),
  );
}

export function cachePaused(history: ShadowHistory, instance: string, model: string) {
  if (!history) return false;
  let misses = 0;
  for (const row of history) {
    if (row.instance !== instance || row.model !== model || row.state !== "completed") continue;
    if (row.cacheReset || row.cache?.outcome === "reused") break;
    if (row.cache?.outcome === "low" && ++misses >= 2) return true;
  }
  return false;
}

function followUpEffort(
  previous: OrchestrationV2Run,
  selection: ModelSelection,
  models: readonly ServerProviderModel[],
  reason: ShadowObservation["reason"],
  history: readonly ShadowObservation[],
  text: string,
): TurnEffort | undefined {
  const origin = previous.autoEffort;
  if (!origin || !draftModelPickMatchesThread(selection, autoChatSelection(previous))) return;
  const current = getModelSelectionStringOptionValue(selection, origin.id);
  if (!isEffort(current)) return;
  const active = models.find((model) => model.slug === selection.model);
  const simpleExplanation =
    reason === "explain" &&
    /^(?:(?:can|could) you )?(?:please )?(?:explain|compare|what is the difference between|brainstorm)\b/.test(
      text,
    );
  if (
    (reason === "lookup" || simpleExplanation) &&
    current !== "low" &&
    previous.status === "completed" &&
    supportsAutoEffort(active) &&
    !cachePaused(history, selection.instanceId, selection.model) &&
    (shortSummary.test(text) ||
      ((simpleExplanation ||
        /^(?:what (?:is|does|are)|define|translate|rephrase|summarize)\b/.test(text)) &&
        !/\b(?:should|could|would|best|safer?|risk\w*|evaluate|analy[sz]e|prove|plan|and then|how|cause|root|solution|wrong)\b|[?].*\w/.test(
          text,
        )))
  ) {
    const capability = control(active);
    const { suggested } = predict(
      reason,
      current,
      undefined,
      history,
      selection.instanceId,
      selection.model,
    );
    if (!capability || capability.id !== origin.id || !capability.canRaise) return;
    const value =
      suggested === "low" && capability.choices.includes("low")
        ? "low"
        : (suggested === "low" || suggested === "medium") && capability.choices.includes("medium")
          ? "medium"
          : undefined;
    return value && value !== current ? { id: origin.id, value, singleTurn: true } : undefined;
  }
  if (
    current === "low" &&
    reason === "explain" &&
    !origin.manualModel &&
    supportsAutoEffort(active) &&
    control(active)?.choices.includes("medium")
  ) {
    return { id: origin.id, value: "medium", upgrade: true };
  }
  if (current === "xhigh") return;
  const demanding = reason === "complex" || reason === "raise" || reason === "retry";
  if (!demanding && reason !== "work" && reason !== "continue") return;
  const top = demanding || origin.manual === "xhigh" || origin.restoreExtraHigh;
  if (current === "high" && !top) return;
  const original =
    current === "low" && origin.manualModel
      ? models.find((model) => model.slug === origin.manualModel && !model.isLegacy)
      : undefined;
  for (const model of [original, active]) {
    if (!model || (model === original && !compatibleOptions(selection, model, origin.id))) continue;
    const capability = control(model);
    if (!capability || capability.id !== origin.id) continue;
    const value =
      top && capability.choices.includes("xhigh")
        ? "xhigh"
        : capability.choices.includes("high")
          ? "high"
          : "xhigh";
    if (value === current || !capability.choices.includes(value)) continue;
    return {
      id: origin.id,
      value,
      upgrade: true,
      ...(model.slug !== selection.model ? { model: model.slug } : {}),
    };
  }
}

export function chooseTurnEffort(input: {
  history: ShadowHistory;
  selection: ModelSelection;
  models: readonly ServerProviderModel[];
  threadId: ThreadId;
  text: string;
  attached: boolean;
  previousRun?: OrchestrationV2Run | undefined;
  quickModel?: string | undefined;
}): TurnEffort | undefined {
  const { history, selection, models, text, threadId, attached } = input;
  if (!history) return;
  const trimmed = prefix(text);
  if ((!trimmed && !attached) || trimmed.startsWith("/") || isClaudeUltrathinkPrompt(trimmed))
    return;
  const reason = classify(trimmed, attached, !!input.previousRun);
  if (input.previousRun) {
    if (input.previousRun.threadId !== threadId) return;
    if (
      (reason === "lookup" || reason === "explain") &&
      (attached ||
        text.length > 180 ||
        text.includes("<t3_context") ||
        text.includes("<assistant_citations>"))
    )
      return;
    return followUpEffort(input.previousRun, selection, models, reason, history, trimmed);
  }
  if (attached || text.length > 2048) return;
  if (reason === "uncertain" || reason === "taste") return;
  const primary = models.find((m) => m.slug === selection.model);
  if (!supportsAutoEffort(primary)) return;
  const descriptor = control(primary);
  if (!descriptor) return;
  const { id, choices } = descriptor;
  const selected = getModelSelectionStringOptionValue(selection, id) ?? null;
  if (selected !== null && (!isEffort(selected) || !choices.includes(selected))) return;
  const previous = history.find((o) => o.thread === threadId);
  const { suggested } = predict(
    reason,
    selected,
    previous,
    history,
    selection.instanceId,
    selection.model,
  );
  if (!suggested) return;
  // Choose the nearest supported level above the request before stepping down.
  const available = levels.filter((level) => choices.includes(level));
  const value =
    available.find((level) => levels.indexOf(level) >= levels.indexOf(suggested)) ??
    available.at(-1);
  const paused = cachePaused(history, selection.instanceId, selection.model);
  if (
    !value ||
    (paused && (!isEffort(selected) || levels.indexOf(value) < levels.indexOf(selected))) ||
    (levels.indexOf(suggested) >= 2 && levels.indexOf(value) < 2) ||
    (reason === "lower" &&
      selected &&
      isEffort(selected) &&
      levels.indexOf(value) > levels.indexOf(selected))
  )
    return;
  const quick =
    reason === "lookup" &&
    value === "low" &&
    input.quickModel &&
    input.quickModel !== selection.model &&
    !paused &&
    !cachePaused(history, selection.instanceId, input.quickModel)
      ? models.find((m) => m.slug === input.quickModel && offersQuickEffort(m, primary))
      : undefined;
  if (quick && compatibleOptions(selection, quick, id)) {
    return { id, value, model: quick.slug };
  }
  return { id, value };
}

type WindowData = Pick<ThreadStructure, "runs" | "messages" | "attempts" | "providerTurns">;
type Complete = Extract<TurnTokenUsage, { usageStatus: "complete" }>;

function totals(usage: readonly Complete[]) {
  const sum = (
    key:
      | "inputTokens"
      | "outputTokens"
      | "cachedInputTokens"
      | "cacheCreationTokens"
      | "reasoningTokens",
  ) => usage.reduce((n, u) => n + (u[key] ?? 0), 0);
  return {
    input: sum("inputTokens"),
    output: sum("outputTokens"),
    ...(usage.every((u) => u.cachedInputTokens !== undefined)
      ? { cached: sum("cachedInputTokens") }
      : {}),
    ...(usage.every((u) => u.cacheCreationTokens !== undefined)
      ? { written: sum("cacheCreationTokens") }
      : {}),
    ...(usage.every((u) => u.reasoningTokens !== undefined)
      ? { reasoning: sum("reasoningTokens") }
      : {}),
  };
}

type Attempt = WindowData["attempts"][number];
type Turn = WindowData["providerTurns"][number];

function turnFacts(attempts: readonly Attempt[], roots: ReadonlyMap<string, Turn[]>) {
  const models = new Set<string>();
  const usage: Complete[] = [];
  let complete = attempts.length > 0;
  for (const [i, a] of attempts.entries()) {
    const turns = roots.get(a.id);
    if (!turns?.length || a.attemptOrdinal !== i + 1) complete = false;
    for (const t of turns ?? []) {
      const counts = t.turnTokenUsage;
      if (t.model) models.add(t.model);
      for (const model of counts?.models ?? []) models.add(model);
      if (counts?.usageStatus !== "complete" || counts.localCommand || t.promptDropped) {
        complete = false;
      } else {
        usage.push(counts);
      }
    }
  }
  return {
    ...(models.size ? { reportedModel: [...models].join(", ").slice(0, 160) } : {}),
    ...(complete ? { usage: totals(usage) } : {}),
  };
}

// Index the loaded window once. A steer shares a run with the original prompt and
// must never get a second copy of the run's usage.
export function promptEfforts(data: Pick<WindowData, "runs" | "attempts" | "providerTurns">) {
  const byRun = new Map<string, OrchestrationV2Run>();
  const byOrdinal = new Map<number, OrchestrationV2Run>();
  const attempts = new Map<string, Attempt[]>();
  const rootIds = new Map<string, string>();
  const roots = new Map<string, Turn[]>();
  for (const run of data.runs) {
    if (
      run.status !== "queued" &&
      !run.steerWhenReadyRunId &&
      !run.restartContinuationOfRunId &&
      !run.usageLimitContinuationOfRunId &&
      !run.manualContinuationOfRunId
    ) {
      byRun.set(run.id, run);
      byOrdinal.set(run.ordinal, run);
    }
  }
  for (const a of data.attempts) {
    const group = attempts.get(a.runId) ?? [];
    group.push(a);
    attempts.set(a.runId, group);
    rootIds.set(a.id, a.rootNodeId);
  }
  for (const t of data.providerTurns) {
    const id = t.runAttemptId;
    if (!id || rootIds.get(id) !== t.nodeId) continue;
    const group = roots.get(id) ?? [];
    group.push(t);
    roots.set(id, group);
  }
  function singleTurn(run: OrchestrationV2Run) {
    const group = attempts.get(run.id);
    if (run.status !== "completed" || group?.length !== 1 || group[0]?.attemptOrdinal !== 1) return;
    const turns = roots.get(group[0].id);
    const turn = turns?.[0];
    if (
      turns?.length !== 1 ||
      turn?.status !== "completed" ||
      turn.promptDropped ||
      turn.turnTokenUsage?.localCommand ||
      turn.turnTokenUsage?.usageStatus !== "complete"
    )
      return;
    return turn;
  }
  function cacheCheck(run: OrchestrationV2Run): typeof CacheCheck.Type | undefined {
    const current = singleTurn(run);
    const counts = current?.turnTokenUsage?.requestCache;
    if (!counts || !current || counts.firstCachedInputTokens > counts.firstInputTokens) return;
    const sample = { input: counts.firstInputTokens, cached: counts.firstCachedInputTokens };
    const prior = byOrdinal.get(run.ordinal - 1);
    if (!prior || prior.threadId !== run.threadId) return sample;
    const a = prior.modelSelection;
    const b = run.modelSelection;
    if (a.instanceId !== b.instanceId || a.model !== b.model)
      return { ...sample, outcome: "changed" };
    const previous = singleTurn(prior);
    const baseline = previous?.turnTokenUsage?.requestCache?.lastInputTokens;
    if (
      !previous ||
      !baseline ||
      !previous.completedAt ||
      !current.startedAt ||
      previous.providerThreadId !== current.providerThreadId ||
      prior.contextHandoffId ||
      run.contextHandoffId
    )
      return sample;
    const matches = (turn: Turn) =>
      (!turn.model || turn.model === b.model) &&
      !turn.turnTokenUsage?.models?.some((name) => name !== b.model);
    if (!matches(previous) || !matches(current)) return sample;
    const from = formatSelectedEffort(a);
    const to = formatSelectedEffort(b);
    if (!isEffort(from) || !isEffort(to) || from === to) return sample;
    const effortId = a.options?.find((o) => isTurnId(o.id) && o.value === from)?.id;
    if (!effortId || getModelSelectionStringOptionValue(b, effortId) !== to) return sample;
    const withoutEffort = (s: ModelSelection) => ({
      ...s,
      options: s.options?.filter((o) => o.id !== effortId) ?? [],
    });
    if (!draftModelPickMatchesThread(withoutEffort(a), withoutEffort(b))) return sample;
    const gap =
      DateTime.toEpochMillis(current.startedAt) - DateTime.toEpochMillis(previous.completedAt);
    // Compare with the previous input, not this prompt's size. A large new message can
    // have a low hit rate even when the entire earlier conversation was reused.
    if (gap < 0 || gap > 240_000 || baseline < 4096 || sample.input < baseline) return sample;
    if (sample.cached >= baseline * 0.9) return { ...sample, outcome: "reused" };
    if (sample.cached < baseline * 0.5) return { ...sample, outcome: "low" };
    return sample;
  }
  return (runId: string) => {
    const run = byRun.get(runId);
    if (!run) return;
    const auto = run.autoEffort?.inherited ? undefined : run.autoEffort;
    const selected = auto
      ? auto.manual
      : (formatSelectedEffort(run.modelSelection)?.slice(0, 48) ?? null);
    const applied = auto && getModelSelectionStringOptionValue(run.modelSelection, auto.id);
    const manualModel = auto?.manualModel?.slice(0, 120);
    const state = stateOf(run.status);
    const cache = cacheCheck(run);
    return {
      run: run.id,
      ordinal: run.ordinal,
      model: run.modelSelection.model.slice(0, 120),
      instance: run.modelSelection.instanceId,
      ...(manualModel ? { manualModel } : {}),
      ...(isEffort(applied) ? { applied } : {}),
      ...(auto?.singleTurn ? { singleTurn: true as const } : {}),
      selected,
      state,
      ...(state === "active" ? {} : turnFacts(attempts.get(run.id) ?? [], roots)),
      ...(cache ? { cache } : {}),
    };
  };
}

export type PromptEffort = Pick<
  ShadowObservation,
  | "run"
  | "ordinal"
  | "selected"
  | "applied"
  | "singleTurn"
  | "model"
  | "manualModel"
  | "reportedModel"
  | "usage"
  | "cache"
  | "state"
>;

function stateOf(status: OrchestrationV2Run["status"]): ShadowObservation["state"] {
  switch (status) {
    case "completed":
    case "failed":
    case "cancelled":
    case "rolled_back":
    case "interrupted":
      return status;
    default:
      return "active";
  }
}

function isPrompt(message: WindowData["messages"][number]) {
  return (
    message.role === "user" &&
    message.createdBy === "user" &&
    (message.creationSource === "web" || message.creationSource === "mobile") &&
    !message.scheduledTaskId &&
    !message.workflowScript &&
    !message.senderThreadId &&
    !message.linkedSender &&
    !message.idleCompaction &&
    !message.notification &&
    !message.delegatedCompletion
  );
}

function prefix(text: string) {
  return text
    .slice(0, 2048)
    .split(/<assistant_citations>|<t3_context\b/, 1)[0]!
    .trim()
    .toLowerCase()
    .replaceAll("’", "'")
    .replace(/\s+/g, " ");
}

// Only metadata from the live chat and a bounded prefix of a new user message enter the
// classifier. The verdict is frozen before attaching outcomes, including on reconnect.
export function observeShadow(
  history: ShadowHistory,
  data: WindowData,
  after: number,
  lookup = promptEfforts(data),
): ShadowHistory {
  if (!history) return false;
  let next = history;
  const messages = data.messages.slice(-64);
  const latest = messages.slice(-8).findLast(isPrompt);
  for (const run of data.runs.slice(-8)) {
    const receipt = lookup(run.id);
    if (!receipt) continue;
    const { state, selected, instance, manualModel, model, usage, reportedModel, cache } = receipt;
    const existing = next.find((o) => o.run === run.id);
    if (existing) {
      const steer =
        latest?.runId === run.id &&
        latest !== messages.find((m) => m.runId === run.id && isPrompt(m))
          ? feedback(prefix(latest.text))
          : undefined;
      const changed =
        usage &&
        (!existing.usage ||
          usage.input !== existing.usage.input ||
          usage.output !== existing.usage.output ||
          usage.cached !== existing.usage.cached ||
          usage.written !== existing.usage.written ||
          usage.reasoning !== existing.usage.reasoning);
      if (
        existing.state === state &&
        !changed &&
        (!cache ||
          (existing.cache?.input === cache.input &&
            existing.cache.cached === cache.cached &&
            (!cache.outcome || cache.outcome === existing.cache.outcome))) &&
        (!reportedModel || reportedModel === existing.reportedModel) &&
        (!steer || steer === existing.response)
      )
        continue;
      next = next.map((o) =>
        o === existing
          ? {
              ...o,
              state,
              ...(usage ? { usage } : {}),
              ...(cache && (!existing.cache?.outcome || cache.outcome) ? { cache } : {}),
              ...(reportedModel ? { reportedModel } : {}),
              ...(steer ? { response: steer } : {}),
            }
          : o,
      );
      continue;
    }
    if (
      run.ordinal <= after ||
      state === "rolled_back" ||
      run.delegatedTaskId ||
      run.delegatedCompletion
    )
      continue;
    const message = messages.find((m) => m.runId === run.id && isPrompt(m));
    if (!message) continue;
    const text = prefix(message.text);
    if (text.startsWith("/") || (!text && !message.attachments.length)) continue;
    const previous = next.find((o) => o.thread === run.threadId && o.ordinal === run.ordinal - 1);
    const reason = run.sourcePlanRef
      ? "continue"
      : classify(
          text,
          message.attachments.length > 0 || !!message.context?.records.length,
          run.ordinal > 1,
        );
    if (
      previous &&
      (reason === "taste" || reason === "retry" || reason === "raise" || reason === "lower")
    ) {
      next = next.map((o) => (o === previous ? { ...o, response: reason } : o));
    }
    const observation: ShadowObservation = {
      ...receipt,
      thread: run.threadId,
      at: DateTime.toEpochMillis(run.requestedAt),
      reason,
      ...predict(reason, selected, previous, next, instance, manualModel ?? model),
    };
    next = [observation, ...next].slice(0, 50);
  }
  return next;
}

// Output includes reasoning and is available even when the provider cannot
// break it out. Comparing total input would mostly measure repeated cache reads.
export function outputComparison(row: ShadowObservation, history: readonly ShadowObservation[]) {
  const usage = row.usage;
  if (
    !row.applied ||
    row.ordinal !== 1 ||
    !isEffort(row.selected) ||
    row.applied === row.selected ||
    row.manualModel ||
    !row.instance ||
    !usage ||
    row.state !== "completed" ||
    !["lookup", "explain", "work"].includes(row.reason)
  )
    return;
  const samples: number[] = [];
  for (const other of history) {
    if (
      other.applied ||
      other.ordinal !== 1 ||
      other.state !== "completed" ||
      !other.usage ||
      other.instance !== row.instance ||
      other.model !== row.model ||
      other.reportedModel !== row.reportedModel ||
      other.selected !== row.selected ||
      other.reason !== row.reason ||
      other.usage.input > usage.input * 2 ||
      other.usage.input * 2 < usage.input
    )
      continue;
    samples.push(other.usage.output);
  }
  if (samples.length < 3) return;
  samples.sort((a, b) => a - b);
  const middle = Math.floor(samples.length / 2);
  const median = Math.round(
    (samples[middle]! + samples[Math.floor((samples.length - 1) / 2)]!) / 2,
  );
  return { median, count: samples.length, difference: median - usage.output };
}

export function autoUsage(history: readonly ShadowObservation[]) {
  let auto = 0;
  let changed = 0;
  let matched = 0;
  let difference = 0;
  for (const row of history) {
    if (!row.applied) continue;
    auto++;
    if (row.selected === row.applied && !row.manualModel) continue;
    changed++;
    const comparison = outputComparison(row, history);
    if (!comparison) continue;
    matched++;
    difference += comparison.difference;
  }
  return { auto, changed, matched, difference };
}
