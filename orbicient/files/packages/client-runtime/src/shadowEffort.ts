import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { TaskIntent } from "@t3tools/contracts/ipc";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  TurnEffortId,
  type OrchestrationV2Run,
  type TurnEffort,
} from "@t3tools/contracts/orchestrationV2";
import type { TurnTokenUsage } from "@t3tools/contracts/providerRuntime";
import type { ServerProviderModel } from "@t3tools/contracts/server";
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

type AutoChoice = Exclude<TurnEffort, { manual: string }>;
const Effort = Schema.Literals(["low", "medium", "high", "xhigh"]);
const isEffort = Schema.is(Effort);
const isWorkingLevel = (level: unknown) => level === "max" || isEffort(level);
const isTaskIntent = Schema.is(TaskIntent);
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
  elapsedMs: Schema.optionalKey(Schema.Number),
  policy: Schema.optionalKey(Schema.String),
  inherited: Schema.optionalKey(Schema.Boolean),
  manualOverride: Schema.optionalKey(Schema.Literal(true)),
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
  onDevice: Schema.optionalKey(Schema.Boolean),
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
    /\bstill (?:doesn't|does not|won't|not working|fails?|failing|broken|\w+ twice|happens?|crash\w*)\b|\b(?:same (?:bug|error|failure)|didn't (?:work|fix)|try again|broke again)\b/.test(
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

const codeRequest =
  /\b(?:stack trace|typeerror|syntaxerror|referenceerror|segmentation fault|send me (?:a|the) (?:merge|patch|function)|(?:deleted|removed) (?:item|record|file) (?:comes back|reappears))\b/;
const shortSummary =
  /^(?:(?:can|could) you )?(?:please )?(?:(?:give me )?a (?:quick|short|brief) summary|summarize (?:that|this|it|the (?:above|last answer))|tl;?dr)[.!?]?$/;

const statusQuestion =
  /^(?:how (?:(?:much|many) (?:(?:is|are) )?left|far (?:along )?are (?:we|you)|(?:is it|are things) going)|(?:any )?(?:progress|updates?|news)|(?:what's|what is) the (?:current )?(?:progress|status)|(?:are (?:we|you) )?done\?)[?!.]*$/;
const acknowledgment =
  /^(?:(?:i (?:have )?)?committed (?:and|&) pushed|done|installed|thanks|thank you)[!.]*$/;
const approval =
  /^(?:(?:done|alright|good|now|and|so|also|okay|yeah|yep)[\s,.!]+){0,3}(?:(?:you|we) (?:can|will) (?:now )?)?(?:go (?:right )?ahead\b|go (?:for|with)\b|keep going\b|carry on\b|continue\b|proceed\b|(?:i )?approve(?:d)?\b|(?:go|start(?: it| now| again)?|next|looks good(?: to me)?)[!.]*$)/;

// A context-free classification can miss that a short reply authorizes a plan.
function questionForReview(text: string) {
  if (/^(?:can|could|would|will) (?:you|we)\b/.test(text))
    return /^(?:can|could|would|will) (?:you|we) (?:please )?(?:explain|tell|show|summarize|describe|compare)\b/.test(
      text,
    );
  return /[?？]$|^(?:what|when|which|where|why|who|how|is|are|did|does|do|has|have)\b/.test(text);
}

// A local verdict only fills in for rules that could not decide, and it cannot
// turn a follow-up instruction into a question.
function settle(
  rule: ShadowObservation["reason"],
  intent: TaskIntent | null | undefined,
  request: string,
  followUp: boolean,
): { reason: ShadowObservation["reason"]; judged: boolean } {
  if (
    rule !== "uncertain" ||
    !isTaskIntent(intent) ||
    (followUp && (intent === "lookup" || intent === "explain") && !questionForReview(request))
  )
    return { reason: rule, judged: false };
  return { reason: intent, judged: true };
}

const repositoryAction =
  /^(?:(?:can|could|would) (?:you|we) |you can |let's )?(?:please )?(?:git )?(?:commit|push|merge|rebase|cherry-pick)\b|\b(?:commit (?:and|&) push|merge (?:the |this )?(?:branch|pr|pull request))\b/;

const directExplanation =
  /^(?:(?:can|could) you )?(?:please )?(?:explain|walk me through|compare|what is the difference between|brainstorm|how (?:does|do|did) .+ work)\b/;
const diagnosis =
  /\b(?:root cause|diagnos\w*|crash(?:es|ed|ing)?|fail(?:s|ed|ures?|ing)?|broken|regressions?|intermittent|flaky|time[sd]? out|timeouts?|memory leaks?|slow(?:er|down)?|unresponsive|bottlenecks?|freez(?:es|ing)|faulty|incorrect|unexpected|wrong (?:value|result|answer|total|output|count)s?|off[- ]by[- ]one)\b/;
const derivedAnswer =
  /\b(?:calculat\w*|comput(?:e|ing)|derive|enumerate|prove|shortest|earliest|minimum|maximum|fewest|optimal|(?:final|remaining|closing|net) (?:amount|balance|total|count|value|cost|state|order)s?|(?:checksum|product|sum|average|median|total|probability) (?:of|for)|all possible|every (?:pair|outcome|ordering|combination|permutation)|in what order)\b/;
const actors = /\b(?:requests?|workers?|threads?|transactions?|processes?|writers?|clients?)\b/;
const concurrent =
  /\b(?:at once|at the same time|parallel|simultaneously|concurrently|interleav\w*|overlap\w*)\b/;
const integrityRisk =
  /\b(?:data loss|(?:los(?:e|ing|t)|dropped) (?:data|changes|updates?|writes?)|concurrent (?:writes?|updates?|edits?)|race conditions?|deadlocks?|corrupt\w*|rollback|zero[- ]downtime|production database|privilege escalation|migrat\w*|security audit)\b/;

function classify(text: string, attached: boolean, followUp: boolean): ShadowObservation["reason"] {
  // Recognize a stand-alone definition before interpreting a term as an operation.
  if (
    !attached &&
    /^(?:(?:what is|what's) (?:a|an)|define) [a-z-]+(?: [a-z-]+){0,2}[?.]?$/.test(text) &&
    !/\b(?:best|good|safe|better|way|strategy|plan|and|or|for|to|with|if)\b/.test(text)
  )
    return "lookup";
  if (
    integrityRisk.test(text) ||
    (actors.test(text) && concurrent.test(text)) ||
    /\b(?:complex (?:new )?(?:feature|implementation|refactor|system|project)|distributed systems?|backward[s]? compatibilit\w*|across (?:multiple|all) (?:files|services|packages|platforms)|end[- ]to[- ]end implementation)\b/.test(
      text,
    )
  )
    return "complex";
  const signal = feedback(text);
  if (signal === "raise" || signal === "retry") return signal;
  if (followUp && attached) return "work";
  if (signal) return signal;
  if (
    diagnosis.test(text) ||
    derivedAnswer.test(text) ||
    codeRequest.test(text) ||
    (/\bhow many\b/.test(text) && /\b(?:and|where|if|above|below)\b/.test(text)) ||
    (/\b(?:translate|convert|rewrite|port)\b/.test(text) &&
      /\b(?:module|code|function|class|script|python|rust|typescript|javascript)\b/.test(text))
  )
    return "work";
  if (
    shortSummary.test(text) ||
    statusQuestion.test(text) ||
    /^(?:which|what) port does [a-z0-9 -]+ use[?.]?$/.test(text) ||
    /^(?:(?:what|which) (?:port|version|branch|model|file|release|build)(?: (?:is|are|was) (?:it|active|current|we using|in use))?|(?:when|where|what) (?:is|was) (?:the )?(?:(?:next|latest|current|last) )?(?:port|version|branch|release|build|commit|update))(?: number)?[?.]?$/.test(
      text,
    )
  )
    return "lookup";
  if (
    repositoryAction.test(text) ||
    /\b(?:risks?|evaluate|analy[sz]e|root cause|best (?:way|approach)|safer|solution|wrong|plan|recommend\w*)\b/.test(
      text,
    )
  )
    return "work";
  if (
    approval.test(text) ||
    /^(?:sounds good|that sounds (?:really )?(?:good|great)|yes|ok(?:ay)?|sure|please (?:do|proceed|continue)|great|perfect|let's|do (?:it|that|those)|we (?:can )?go (?:for|with)|start (?:it|with))\b/.test(
      text,
    )
  )
    return "continue";
  if (
    /\b(?:implement\w*|benchmark\w*|verify|research|check (?:the|this|that|if|whether|why)|build|develop|integrate|debug|troubleshoot|optimize|prototype|set up|new feature|make (?:a|an|the|me)|come up with (?:a|an|the) (?:plan|solution)|investigate|deploy|refactor|redesign|release|delete|fix|update|install|review|add|write|remove|create|run|test|change|modify|ship|port|rewrite the (?:app|module|code)|make (?:it|this|that) work|do (?:it|that|this)|apply (?:it|the plan)|design|architect\w*)\b/.test(
      text,
    )
  )
    return "work";
  if (
    /\b(?:production|authentication|permissions?|credentials|payments?|database|data integrity|privacy|security|decrypt|deployment|dependencies|multi[- ]?step|across|trade-?offs?|accessibility (?:problems?|issues?|audit))\b/.test(
      text,
    )
  )
    return "work";
  if (!attached && directExplanation.test(text)) return "explain";
  if (attached || /\b(?:this|that|it|these|those|previous|above|our|my|here)\b/.test(text))
    return "uncertain";
  if (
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
  const current = selected === "max" ? "xhigh" : isEffort(selected) ? selected : null;
  switch (reason) {
    case "lookup":
      return "low";
    case "explain":
      return "medium";
    case "lower":
      return current === "xhigh" ? "high" : current === "high" ? "medium" : current ? "low" : null;
    case "uncertain":
      return "high";
  }
  // Auto never lowers Max for real work, so it has nothing to suggest there.
  if (selected === "max") return null;
  switch (reason) {
    case "work":
      return current === "xhigh" ? "xhigh" : "high";
    case "complex":
      return "xhigh";
    case "raise":
      return current === "low" ? "medium" : current === "medium" ? "high" : "xhigh";
    case "retry":
      return previous?.reason === "retry" || previous?.state === "failed" || current === "xhigh"
        ? "xhigh"
        : "high";
    case "continue":
      return previous?.suggested === "xhigh" || current === "xhigh" ? "xhigh" : "high";
    case "taste":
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
  judged = false,
): Pick<ShadowObservation, "suggested" | "baseline"> {
  // A classification without the conversation is weaker evidence than a known risk or retry.
  const baseline =
    judged &&
    (reason === "work" || (reason === "complex" && selected !== "xhigh" && selected !== "max"))
      ? "high"
      : suggest(reason, selected, previous);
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

export function effortControl(model: ServerProviderModel | undefined) {
  const controls = model?.capabilities?.optionDescriptors?.filter(isReasoningSelect);
  if (controls?.length !== 1 || controls[0]?.role === "mode") return;
  const descriptor = controls[0];
  if (!descriptor || !isTurnId(descriptor.id)) return;
  const choices = selectableProviderOptionChoices(descriptor).map((choice) => choice.id);
  return {
    id: descriptor.id,
    choices,
    current: descriptor.currentValue,
    canRaise: choices.includes("high") || choices.includes("xhigh"),
  };
}

export function supportsAutoEffort(model: ServerProviderModel | undefined) {
  // Custom slugs can inherit another model's controls even when the provider
  // has never advertised those levels for them.
  if (!model || model.isCustom || model.isLegacy) return false;
  const descriptor = effortControl(model);
  return (
    !!descriptor?.canRaise &&
    levels.filter((level) => descriptor.choices.includes(level)).length > 1
  );
}

// Choosing the first effort needs only a native picker. Temporary reductions
// also require a provider that can preserve the cached prefix on both switches.
export function supportsBalancedEffort(model: ServerProviderModel | undefined) {
  return model?.supportsEffortUpdates === true && supportsAutoEffort(model);
}

export function offersQuickEffort(
  model: ServerProviderModel,
  primary: ServerProviderModel | undefined,
) {
  const target = effortControl(model);
  const source = effortControl(primary);
  return (
    supportsBalancedEffort(model) &&
    primary &&
    supportsBalancedEffort(primary) &&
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
  judged: boolean,
): AutoChoice | undefined {
  const origin = previous.autoEffort;
  if (
    !origin ||
    previous.status === "rolled_back" ||
    !draftModelPickMatchesThread(selection, autoChatSelection(previous))
  )
    return;
  const active = models.find((model) => model.slug === selection.model);
  const current =
    getModelSelectionStringOptionValue(selection, origin.id) ??
    effortControl(active)?.current ??
    "default";
  if (current !== "default" && !isWorkingLevel(current)) return;
  const question = reason === "lookup" || reason === "explain";
  const fallback =
    (reason === "uncertain" || (judged && reason === "work")) &&
    (current === "xhigh" || current === "max");
  if (
    (question || fallback || reason === "lower") &&
    current !== "low" &&
    supportsBalancedEffort(active) &&
    !cachePaused(history, selection.instanceId, selection.model)
  ) {
    const capability = effortControl(active);
    if (!capability || capability.id !== origin.id) return;
    const { suggested } = predict(
      reason,
      current,
      undefined,
      history,
      selection.instanceId,
      selection.model,
      judged,
    );
    if (!suggested) return;
    const value = levels.find(
      (level) =>
        levels.indexOf(level) >= levels.indexOf(suggested) && capability.choices.includes(level),
    );
    if (!value || value === "xhigh" || value === current) return;
    if (value === "high" && current !== "xhigh" && current !== "max") return;
    return { id: origin.id, value, singleTurn: true };
  }
  if (
    current === "low" &&
    reason === "explain" &&
    !origin.manualModel &&
    supportsAutoEffort(active)
  ) {
    const capability = effortControl(active);
    if (capability?.id !== origin.id) return;
    const value = levels.find((level) => level !== "low" && capability.choices.includes(level));
    if (value) return { id: origin.id, value, upgrade: true };
  }
  if (current === "xhigh" || current === "max") return;
  const demanding = reason === "complex" || reason === "raise" || reason === "retry";
  const outgrewQuickModel =
    current === "low" && origin.manualModel && (reason === "uncertain" || reason === "explain");
  if (
    !demanding &&
    reason !== "work" &&
    reason !== "continue" &&
    reason !== "uncertain" &&
    !outgrewQuickModel
  )
    return;
  const top =
    reason !== "uncertain" &&
    !judged &&
    (demanding || origin.manual === "xhigh" || origin.manual === "max" || origin.restoreExtraHigh);
  if (current === "high" && !top) return;
  const original =
    current === "low" && origin.manualModel
      ? models.find((model) => model.slug === origin.manualModel && !model.isLegacy)
      : undefined;
  for (const model of [original, active]) {
    if (
      !model ||
      model.isCustom ||
      model.isLegacy ||
      (model === original && !compatibleOptions(selection, model, origin.id))
    )
      continue;
    const capability = effortControl(model);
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

type EffortInput = {
  history: ShadowHistory;
  selection: ModelSelection;
  models: readonly ServerProviderModel[];
  threadId: ThreadId;
  text: string;
  attached: boolean;
  previousRun?: OrchestrationV2Run | undefined;
  quickModel?: string | undefined;
  resume?: boolean;
};

export function draftSuggestion(
  input: Pick<EffortInput, "history" | "threadId" | "text" | "attached" | "selection"> & {
    followUp: boolean;
  },
) {
  const { history, threadId, text, attached, selection } = input;
  const request = requestText(text);
  if (!history || !request || request.startsWith("/") || isClaudeUltrathinkPrompt(request)) return;
  const reason = classify(request, attached, input.followUp);
  const selected = formatSelectedEffort(selection) ?? null;
  const previous = history.find((row) => row.thread === threadId);
  return {
    reason,
    ...predict(reason, selected, previous, history, selection.instanceId, selection.model),
  };
}

// Only send a short, complete request to the local classifier. The thread,
// ratings and prior effort never enter its context.
export function effortJudgePrompt(input: EffortInput): string | undefined {
  const { history, text, selection, models, previousRun } = input;
  if (
    !history ||
    input.attached ||
    text.length > 600 ||
    /<t3_context\b|<assistant_citations>|<assistant-quote-/i.test(text)
  )
    return;
  const request = text.trim();
  if (
    !request ||
    request.startsWith("/") ||
    isClaudeUltrathinkPrompt(request) ||
    acknowledgment.test(requestText(request))
  )
    return;
  if (
    previousRun &&
    (previousRun.threadId !== input.threadId ||
      (!input.resume &&
        (!previousRun.autoEffort ||
          !draftModelPickMatchesThread(selection, autoChatSelection(previousRun)))))
  )
    return;
  const primary = models.find((model) => model.slug === selection.model);
  if (!supportsAutoEffort(primary)) return;
  const descriptor = effortControl(primary);
  if (!descriptor) return;
  const selected = getModelSelectionStringOptionValue(selection, descriptor.id);
  if (
    selected != null &&
    selected !== "default" &&
    (!isWorkingLevel(selected) || !descriptor.choices.includes(selected))
  )
    return;
  return classify(requestText(text), false, !!previousRun) === "uncertain" ? request : undefined;
}

export function chooseTurnEffort(input: EffortInput, intent?: TaskIntent): AutoChoice | undefined {
  const { history, selection, models, text, threadId, attached } = input;
  if (!history) return;
  const trimmed = requestText(text);
  if ((!trimmed && !attached) || trimmed.startsWith("/") || isClaudeUltrathinkPrompt(trimmed))
    return;
  const rule = classify(trimmed, attached, !!input.previousRun);
  const { reason, judged } = settle(
    rule,
    effortJudgePrompt(input) ? intent : undefined,
    trimmed,
    !!input.previousRun,
  );
  if (input.previousRun) {
    if (input.previousRun.threadId !== threadId) return;
    if (
      (reason === "lookup" || reason === "explain" || reason === "uncertain") &&
      (attached ||
        text.includes("<t3_context") ||
        text.includes("<assistant_citations>") ||
        text.includes("<assistant-quote-"))
    )
      return;
    const previous = input.previousRun;
    const resume =
      input.resume &&
      (!previous.autoEffort ||
        !draftModelPickMatchesThread(selection, autoChatSelection(previous)));
    const active = models.find((model) => model.slug === selection.model);
    const descriptor = effortControl(active);
    if (resume && (!supportsAutoEffort(active) || !descriptor || previous.status === "rolled_back"))
      return;
    const choice = followUpEffort(
      resume && descriptor
        ? {
            ...previous,
            modelSelection: selection,
            autoEffort: {
              id: descriptor.id,
              manual: getModelSelectionStringOptionValue(selection, descriptor.id) ?? null,
            },
          }
        : previous,
      selection,
      models,
      reason,
      history,
      judged,
    );
    return resume && choice ? { ...choice, resume: true } : choice;
  }
  if (attached) return;
  if (reason === "taste") return;
  const primary = models.find((m) => m.slug === selection.model);
  if (!supportsAutoEffort(primary)) return;
  const descriptor = effortControl(primary);
  if (!descriptor) return;
  const { id, choices } = descriptor;
  const selected = getModelSelectionStringOptionValue(selection, id) ?? null;
  if (
    selected !== null &&
    selected !== "default" &&
    (!isWorkingLevel(selected) || !choices.includes(selected))
  )
    return;
  if (selected === "max" && reason !== "lookup" && reason !== "explain" && reason !== "lower")
    return;
  const previous = history.find((o) => o.thread === threadId);
  const { suggested } = predict(
    reason,
    selected,
    previous,
    history,
    selection.instanceId,
    selection.model,
    judged,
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
    !judged &&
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
    if (!isWorkingLevel(from) || !isWorkingLevel(to) || from === to) return sample;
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
      ...(run.autoEffort?.overridden !== undefined ? { manualOverride: true as const } : {}),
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
  | "manualOverride"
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

function requestText(text: string) {
  return text
    .split(/<assistant_citations>|<t3_context\b/, 1)[0]!
    .trim()
    .toLowerCase()
    .replaceAll("’", "'")
    .replace(/\s+/g, " ")
    .replace(/\? (?:please )?(?:in )?(?:one sentence|briefly|short answer)(?: please)?[.!]?$/, "?");
}

// Freeze the verdict before attaching outcomes, including on reconnect.
export function observeShadow(
  history: ShadowHistory,
  data: WindowData,
  after: number,
  lookup = promptEfforts(data),
  decisions?: ReadonlyMap<string, TaskIntent | null>,
): ShadowHistory {
  if (!history) return false;
  let next = history;
  const messages = data.messages.slice(-64);
  const latest = messages.slice(-8).findLast(isPrompt);
  for (const run of data.runs.slice(-8)) {
    const receipt = lookup(run.id);
    if (!receipt) continue;
    const { state, selected, instance, manualModel, model, usage, reportedModel, cache } = receipt;
    const elapsedMs =
      run.completedAt && run.startedAt
        ? Math.max(
            0,
            DateTime.toEpochMillis(run.completedAt) - DateTime.toEpochMillis(run.startedAt),
          )
        : undefined;
    const existing = next.find((o) => o.run === run.id);
    if (existing) {
      const steer =
        latest?.runId === run.id &&
        latest !== messages.find((m) => m.runId === run.id && isPrompt(m))
          ? feedback(requestText(latest.text))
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
        (elapsedMs === undefined || elapsedMs === existing.elapsedMs) &&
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
              ...(elapsedMs === undefined ? {} : { elapsedMs }),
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
    const text = requestText(message.text);
    if (text.startsWith("/") || (!text && !message.attachments.length)) continue;
    const previous = next.find((o) => o.thread === run.threadId && o.ordinal === run.ordinal - 1);
    const rule = run.sourcePlanRef
      ? "continue"
      : classify(
          text,
          message.attachments.length > 0 || !!message.context?.records.length,
          run.ordinal > 1,
        );
    const intent = rule === "uncertain" ? decisions?.get(message.id) : undefined;
    const { reason, judged } = settle(rule, intent, text, run.ordinal > 1);
    if (
      previous &&
      (reason === "taste" || reason === "retry" || reason === "raise" || reason === "lower")
    ) {
      next = next.map((o) => (o === previous ? { ...o, response: reason } : o));
    }
    const observation: ShadowObservation = {
      ...receipt,
      policy: "auto-4",
      ...(run.autoEffort?.inherited && !receipt.manualOverride ? { inherited: true } : {}),
      ...(elapsedMs === undefined ? {} : { elapsedMs }),
      thread: run.threadId,
      at: DateTime.toEpochMillis(run.requestedAt),
      reason,
      ...(intent === undefined ? {} : { onDevice: intent !== null }),
      ...predict(reason, selected, previous, next, instance, manualModel ?? model, judged),
    };
    next = [observation, ...next].slice(0, 500);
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
    !isWorkingLevel(row.selected) ||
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

export function benchmarkHistory(history: readonly ShadowObservation[]) {
  const chats = new Map<string, number>();
  return history.map(({ thread, run: _run, ...row }) => {
    if (!chats.has(thread)) chats.set(thread, chats.size + 1);
    const counts = row.usage;
    const newTokens =
      counts && counts.cached !== undefined && counts.cached <= counts.input
        ? counts.input - counts.cached + counts.output
        : null;
    return { ...row, chat: chats.get(thread), newTokens };
  });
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
