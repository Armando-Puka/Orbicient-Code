import {
  cachePaused,
  chooseTurnEffort,
  supportsBalancedEffort,
  draftSuggestion,
  effortControl,
  supportsAutoEffort,
  ShadowHistory,
} from "@t3tools/client-runtime/shadow-effort";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { TurnEffortId, type OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import * as Schema from "effect/Schema";
import { createContext, use } from "react";
import { useGT } from "gt-react";
import { GaugeIcon } from "lucide-react";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";
import type { ProviderInstanceEntry } from "../../providerInstances";
import {
  useComposerDraftStore,
  type ComposerThreadDraftState,
  type ComposerThreadTarget,
} from "../../composerDraftStore";
import { cn, randomUUID } from "~/lib/utils";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
const Auto = Schema.Struct({
  enabled: Schema.Boolean,
  judge: Schema.optionalKey(Schema.Boolean),
  quick: Schema.optionalKey(Schema.Struct({ instance: Schema.String, slug: Schema.String })),
});
const initial: typeof Auto.Type = { enabled: true };
const autoKey = (scope: string) => "orbicient:auto-effort:v1:" + scope;
export const historyKey = (scope: string) => "orbicient:shadow:v1:" + scope;

export function useAutoEffort(scope: string) {
  return useLocalStorage(autoKey(scope), initial, Auto);
}

const Override = Schema.NullOr(
  Schema.Struct({
    token: Schema.String,
    instance: Schema.String,
    model: Schema.String,
    id: TurnEffortId,
    value: Schema.String,
    pinned: Schema.Boolean,
  }),
);
const overrideKey = (thread: string) => "orbicient:effort-pick:v1:" + thread;

export function useEffortPicker(
  scope: string,
  thread: string,
  threadId: ThreadId,
  target: ComposerThreadTarget,
  history: ShadowHistory,
  previousRun: OrchestrationV2Run | undefined,
  selection: ModelSelection | undefined,
) {
  const [auto] = useAutoEffort(scope);
  const [pick, save] = useLocalStorage(overrideKey(thread), null, Override);
  return {
    enabled: !!history && auto.enabled,
    pick,
    save,
    threadId,
    target,
    history,
    previousRun,
    selection,
  };
}
export const EffortPickerContext = createContext<ReturnType<typeof useEffortPicker> | null>(null);

export function useEffortPick(
  instance: string | undefined,
  model: ServerProviderModel | undefined,
) {
  const state = use(EffortPickerContext);
  const control = effortControl(model);
  if (!state?.enabled || !instance || !model || !control || !supportsAutoEffort(model)) return;
  const { pick, save } = state;
  const active =
    pick?.instance === instance &&
    pick.model === model.slug &&
    pick.id === control.id &&
    control.choices.includes(pick.value)
      ? pick
      : null;
  return {
    active,
    id: control.id,
    current:
      state.selection?.instanceId === instance && state.selection.model === model.slug
        ? (state.selection.options?.find((o) => o.id === control.id)?.value ?? control.current)
        : control.current,
    select: (id: string, value: string) => {
      if (id !== control.id || !control.choices.includes(value)) return false;
      save({
        token: randomUUID(),
        instance,
        model: model.slug,
        id: control.id,
        value,
        pinned: active?.pinned ?? false,
      });
      return true;
    },
    clear: () => save(null),
    pin: (pinned: boolean) => active && save({ ...active, pinned, token: randomUUID() }),
  };
}

export function pickedOptions(
  pick: Pick<NonNullable<typeof Override.Type>, "id" | "value"> | null | undefined,
  options: ModelSelection["options"],
) {
  return pick
    ? [...(options ?? []).filter((o) => o.id !== pick.id), { id: pick.id, value: pick.value }]
    : options;
}

export function readEffortPick(
  thread: string,
  scope: string,
  selection: ModelSelection,
  models: readonly ServerProviderModel[],
) {
  const key = overrideKey(thread);
  const pick = readLocalStorageValue(key, null, Override);
  if (!pick || pick.instance !== selection.instanceId || pick.model !== selection.model) return;
  const model = models.find((candidate) => candidate.slug === pick.model);
  const control = effortControl(model);
  if (
    !supportsAutoEffort(model) ||
    control?.id !== pick.id ||
    !control.choices.includes(pick.value) ||
    !readLocalStorageValue(autoKey(scope), initial, Auto).enabled ||
    !readLocalStorageValue(historyKey(scope), [], ShadowHistory)
  )
    return;
  return {
    request: { id: pick.id, manual: pick.value },
    consume: () => {
      if (!pick.pinned)
        writeLocalStorageValue(
          key,
          (current) => (current?.token === pick.token ? null : current),
          null,
          Override,
        );
    },
  };
}

export function readAutoSettings(scope: string) {
  return readLocalStorageValue(autoKey(scope), initial, Auto);
}
export function useLabels() {
  const gt = useGT();
  return {
    effort: { low: gt`Low`, medium: gt`Medium`, high: gt`High`, xhigh: gt`Extra high` },
    state: {
      active: gt`Running`,
      completed: gt`Completed`,
      failed: gt`Failed`,
      cancelled: gt`Cancelled`,
      interrupted: gt`Interrupted`,
      rolled_back: gt`Rolled back`,
    },
    why: {
      lookup: gt`This looks like a quick question with a direct answer.`,
      explain: gt`Exploring an idea or explanation calls for moderate reasoning.`,
      work: gt`Implementation or investigation may involve several steps.`,
      complex: gt`A potentially costly mistake warrants deeper reasoning.`,
      continue: gt`A short approval can continue a complex plan.`,
      taste: gt`A design preference alone doesn’t call for more reasoning.`,
      retry: gt`A reported problem calls for another look at the cause.`,
      raise: gt`You asked for more reasoning.`,
      lower: gt`You asked for less reasoning.`,
      uncertain: gt`The request is unclear. High is the fallback.`,
    },
    response: {
      taste: gt`Design feedback`,
      retry: gt`Problem reported`,
      raise: gt`More effort requested`,
      lower: gt`Less effort requested`,
    },
  };
}

export function useEffortLabel() {
  const gt = useGT();
  const { effort } = useLabels();
  return (level: string | null) =>
    Object.entries(effort).find(([id]) => id === level)?.[1] ?? level ?? gt`Default`;
}

function hasContext(draft: ComposerThreadDraftState) {
  return !!(
    draft.images.length ||
    draft.files.length ||
    draft.terminalContexts.length ||
    draft.previewAnnotations.length ||
    draft.reviewComments.length ||
    draft.threadContexts.length ||
    draft.environmentContexts.length ||
    draft.replyTo
  );
}

export function planEffort(
  candidate: Parameters<typeof chooseTurnEffort>[0],
  intent?: Parameters<typeof chooseTurnEffort>[1],
) {
  if (!candidate.resume && !candidate.previousRun) return;
  const choice = chooseTurnEffort(candidate, intent);
  if (!candidate.resume && (choice?.singleTurn || choice?.value === "medium")) return;
  return choice;
}

export function usePlannedEffort(
  entry: ProviderInstanceEntry | undefined,
  model: string | null,
  enabled: boolean,
) {
  const context = use(EffortPickerContext);
  return useComposerDraftStore((store) => {
    if (!enabled || !entry || !model || !context?.enabled) return;
    // A message sent now may join the running turn, whose effort is already set.
    if (context.previousRun && !context.previousRun.completedAt) return;
    const draft = store.getComposerDraft(context.target);
    if (!draft?.prompt.trim() || draft.prompt.trimStart().startsWith("/")) return;
    const selection =
      context.selection?.instanceId === entry.instanceId && context.selection.model === model
        ? context.selection
        : { instanceId: entry.instanceId, model, options: [] };
    return (
      planEffort({
        history: context.history,
        threadId: context.threadId,
        previousRun: context.previousRun,
        selection,
        models: entry.models,
        resume: entry.status === "ready" && !entry.snapshot.modelsRetained,
        text: draft.prompt.trim(),
        attached: hasContext(draft),
      })?.value ?? null
    );
  });
}

export function DraftEffort({
  instance,
  model,
  compact = false,
}: {
  instance: ProviderInstanceId | undefined;
  model: ServerProviderModel | undefined;
  compact?: boolean;
}) {
  const gt = useGT();
  const level = useEffortLabel();
  const labels = useLabels();
  const context = use(EffortPickerContext);
  const picker = useEffortPick(instance, model);
  const draft = useComposerDraftStore((store) =>
    context?.history ? store.getComposerDraft(context.target) : null,
  );
  if (!context?.history || !instance || !model) return null;
  const selection =
    context.selection?.instanceId === instance && context.selection.model === model.slug
      ? context.selection
      : { instanceId: instance, model: model.slug, options: [] };
  const suggestion =
    draft &&
    draftSuggestion({
      history: context.history,
      threadId: context.threadId,
      selection,
      followUp: !!context.previousRun,
      text: draft.prompt,
      attached: hasContext(draft),
    });
  const active = picker?.active;
  if (!picker && !suggestion) return null;
  return (
    <div className={cn("space-y-1.5 border-t pt-2 text-xs", compact ? "mx-2 mt-1 pb-1" : "mt-2")}>
      {suggestion && (
        <div>
          <div className="flex items-center gap-1 font-medium text-info-foreground">
            <GaugeIcon className="size-3.5 shrink-0" aria-hidden />
            {gt`Suggestion`} ·{" "}
            {suggestion.suggested ? level(suggestion.suggested) : gt`Keep current`}
          </div>
          {!compact && (
            <p className="mt-1 text-muted-foreground">{labels.why[suggestion.reason]}</p>
          )}
        </div>
      )}
      {compact &&
        picker &&
        !active &&
        suggestion &&
        (cachePaused(context.history, instance, model.slug) ? (
          <p className="text-warning-foreground">{gt`Low cache reuse twice. Automatic reductions are paused for this model.`}</p>
        ) : !supportsBalancedEffort(model) ? (
          <p className="text-muted-foreground">{gt`Auto picks the starting effort and only raises it for harder work. Changes may rebuild the cache.`}</p>
        ) : null)}
      {active && picker ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="font-medium">
              {active.pinned ? gt`Pinned` : gt`Next prompt`} · {level(active.value)}
            </span>
            <Button size="xs" variant="outline" onClick={picker.clear}>{gt`Use Auto`}</Button>
          </div>
          <label className="flex items-center justify-between gap-2">
            {gt`Keep for this chat`}
            <Switch
              size="sm"
              aria-label={gt`Keep for this chat`}
              checked={active.pinned}
              onCheckedChange={picker.pin}
            />
          </label>
        </>
      ) : picker && compact ? (
        <p className="text-muted-foreground">{gt`Auto is on. Pick a level for one prompt.`}</p>
      ) : null}
    </div>
  );
}
