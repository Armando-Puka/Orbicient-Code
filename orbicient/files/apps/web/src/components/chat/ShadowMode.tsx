import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import {
  cachePaused,
  observeShadow,
  autoUsage,
  benchmarkHistory,
  outputComparison,
  promptEfforts,
  type PromptEffort,
  supportsAutoEffort,
  supportsBalancedEffort,
  ShadowHistory,
  type ShadowObservation,
  type ShadowRating,
} from "@t3tools/client-runtime/shadow-effort";
import type { ThreadOutline } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import {
  CheckIcon,
  CircleAlertIcon,
  GaugeIcon,
  HistoryIcon,
  MessageSquareIcon,
  MinusIcon,
  PlusIcon,
} from "lucide-react";
import { createContext, use, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { useQuietThreadShellSelector } from "~/state/entities";
import type { ProviderInstanceEntry } from "~/providerInstances";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { Select, SelectTrigger, SelectItem, SelectPopup, SelectValue } from "../ui/select";
import {
  EffortPickerContext,
  useEffortPicker,
  historyKey,
  useAutoEffort,
  DraftEffort,
  useLabels,
  useEffortLabel,
} from "./EffortPicker";
import { localIntents, quickChoices } from "./autoEffort";

const empty: ShadowHistory = [];

function useObservations(scope: string, projection: ThreadOutline | null) {
  const [history, save] = useLocalStorage(historyKey(scope), empty, ShadowHistory);
  const cursor = useRef<{ thread: string; after: number } | null>(null);
  const thread = projection?.thread.id;
  const runs = projection?.runs;
  const messages = projection?.messages;
  const attempts = projection?.attempts;
  const providerTurns = projection?.providerTurns;
  const enabled = history !== false;
  const lookup =
    enabled && runs && attempts && providerTurns
      ? promptEfforts({ runs, attempts, providerTurns })
      : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Persist only turns observed on this device, never backfill a loaded transcript.
  useEffect(() => {
    if (!thread || !runs || !messages || !attempts || !providerTurns) return;
    const last = runs.slice(-8).findLast((run) => run.status !== "queued");
    if (cursor.current?.thread !== thread || !history) {
      cursor.current = {
        thread,
        after: last ? last.ordinal - (history && !last.completedAt ? 1 : 0) : 0,
      };
    }
    if (!history || !last || !lookup) return;
    const next = observeShadow(
      history,
      { runs, messages, attempts, providerTurns },
      cursor.current.after,
      lookup,
      localIntents,
    );
    if (last.completedAt) cursor.current.after = Math.max(cursor.current.after, last.ordinal);
    if (next !== history) save(next);
  }, [thread, runs, messages, attempts, providerTurns, history, save, lookup]);
  const rate = (id: string, rating: ShadowRating) =>
    save(
      (current) =>
        current &&
        current.map((row) => {
          if (row.run !== id) return row;
          if (row.rating !== rating) return { ...row, rating };
          const { rating: _, ...rest } = row;
          return rest;
        }),
    );
  const resetCache = (instance: string, model: string) =>
    save((current) => {
      if (!current) return false;
      const last = current.find(
        (o) =>
          o.instance === instance &&
          o.model === model &&
          o.cache?.outcome === "low" &&
          o.state === "completed",
      );
      return current.map((o) => (o === last ? { ...o, cacheReset: true as const } : o));
    });
  return {
    history,
    rate,
    lookup,
    resetCache,
    enable: (enabled: boolean) => save(enabled ? [] : false),
  };
}

const EffortContext = createContext<ReturnType<typeof useObservations> | null>(null);

export function EffortProvider({
  scope,
  projection,
  thread,
  threadId,
  target,
  selection,
  children,
}: {
  scope: string;
  projection: ThreadOutline | null;
  children: ReactNode;
  thread: string;
  threadId: ScopedThreadRef["threadId"];
  target: import("../../composerDraftStore").ComposerThreadTarget;
  selection: import("@t3tools/contracts/modelSelection").ModelSelection | undefined;
}) {
  const observations = useObservations(scope, projection);
  const picker = useEffortPicker(
    scope,
    thread,
    threadId,
    target,
    observations.history,
    projection ? (latestExecutedRun(projection.runs) ?? undefined) : undefined,
    selection,
  );
  return (
    <EffortContext value={observations}>
      <EffortPickerContext value={picker}>{children}</EffortPickerContext>
    </EffortContext>
  );
}

function Choice({ row }: { row: PromptEffort | ShadowObservation }) {
  const gt = useGT();
  const level = useEffortLabel();
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-center gap-1",
        row.applied && "text-info-foreground",
      )}
    >
      <GaugeIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">
        {row.applied ? gt`Auto` : !row.manualOverride && row.ordinal > 1 ? gt`Chat` : gt`Manual`} ·{" "}
        {level(row.applied ?? row.selected)}
      </span>
    </span>
  );
}

export function PromptEffortButton({ runId }: { runId: string }) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const context = use(EffortContext);
  const receipt = context?.lookup?.(runId);
  if (!context?.history || !receipt) return null;
  const observation = context.history.find((o) => o.run === receipt.run);
  const row = observation ? { ...observation, ...receipt } : receipt;
  return (
    <Popover>
      <PopoverTrigger
        render={<Button variant="ghost-muted" size="xs" className="max-w-full min-w-0" />}
        data-scroll-anchor-ignore
      >
        <Choice row={row} />
        {row.cache?.outcome === "low" && (
          <CircleAlertIcon
            aria-label={gt`Low cache reuse`}
            className="size-3.5 text-warning-foreground"
          />
        )}
        {row.usage && (
          <span className="hidden truncate tabular-nums @min-[28rem]:inline">
            · {gt`Output`} {row.usage.output.toLocaleString(locale)}
            {row.usage.reasoning !== undefined && (
              <span className="hidden @min-[40rem]:inline">
                {" "}
                · {gt`Reasoning`} {row.usage.reasoning.toLocaleString(locale)}
              </span>
            )}
          </span>
        )}
      </PopoverTrigger>
      <PopoverPopup align="end" width="lg" padding="none" touchBackdrop>
        <PopoverTitle className="sr-only">{gt`Reasoning effort`}</PopoverTitle>
        <Report row={row} history={context.history} rate={context.rate} />
      </PopoverPopup>
    </Popover>
  );
}

function Difference({ difference }: { difference: number }) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const count = Math.abs(difference).toLocaleString(locale);
  return (
    <span
      className={cn(
        "font-medium tabular-nums",
        difference > 0 && "text-success-foreground",
        difference < 0 && "text-warning-foreground",
      )}
    >
      {difference > 0
        ? gt`≈ ${{ count }} fewer output tokens`
        : difference < 0
          ? gt`≈ ${{ count }} more output tokens`
          : gt`No estimated difference`}
    </span>
  );
}

function exportBenchmarks(history: readonly ShadowObservation[]) {
  const blob = new Blob([JSON.stringify(benchmarkHistory(history), null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.download = "orbicient-reasoning.json";
  link.href = url;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function Summary({ history }: { history: readonly ShadowObservation[] }) {
  const gt = useGT();
  const { auto, changed, matched, difference } = autoUsage(history);
  const measured = benchmarkHistory(history).filter(
    (row) => row.state === "completed" && row.newTokens !== null,
  );
  const locale = useFormattingLocale();
  const retries = history.filter((row) => row.response === "retry").length;
  return (
    <div className="space-y-1 border-b bg-muted/30 px-3.5 py-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">
          {gt`New tokens`} ·{" "}
          {measured.length
            ? measured.reduce((sum, row) => sum + (row.newTokens ?? 0), 0).toLocaleString(locale)
            : "–"}{" "}
          ({measured.length})
        </span>
        <span>
          {gt`Retry signals`} · {retries}
        </span>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">{gt`Estimated output change`}</span>
        <span className="tabular-nums text-muted-foreground">
          {gt`Auto`} {auto} / {history.length} · {gt`Changed`} {changed}
        </span>
      </div>
      {matched ? (
        <div className="flex flex-wrap items-center justify-between gap-1">
          <Difference difference={difference} />
          <span className="text-muted-foreground">
            {gt`Matched`} {matched} / {changed}
          </span>
        </div>
      ) : (
        <p className="text-muted-foreground">
          {changed
            ? gt`Requires three similar manual chat openings for comparison.`
            : gt`Auto hasn’t changed any requests in this history.`}
        </p>
      )}
    </div>
  );
}

function CacheReport({ cache }: { cache: NonNullable<PromptEffort["cache"]> }) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const outcome = cache.outcome;
  return (
    <div className="space-y-1 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-1 font-medium">
        <span>{gt`First request`}</span>
        <span
          className={cn(
            "tabular-nums",
            outcome === "low" && "text-warning-foreground",
            outcome === "reused" && "text-success-foreground",
          )}
        >
          {gt`Cached`} · {cache.cached.toLocaleString(locale)} /{" "}
          {cache.input.toLocaleString(locale)}
        </span>
      </div>
      {outcome && (
        <p
          className={cn(
            "text-2xs",
            outcome === "low" ? "text-warning-foreground" : "text-muted-foreground",
          )}
        >
          {outcome === "reused"
            ? gt`Cache reused after the effort change.`
            : outcome === "changed"
              ? gt`The model changed. Cache reuse can’t be compared.`
              : gt`Low cache reuse after the effort change. The cause is unknown.`}
        </p>
      )}
    </div>
  );
}

function Report({
  row,
  rate,
  history,
}: {
  row: ShadowObservation | PromptEffort;
  history: readonly ShadowObservation[];
  rate: (id: string, rating: ShadowRating) => void;
}) {
  const gt = useGT();
  const labels = useLabels();
  const locale = useFormattingLocale();
  const level = useEffortLabel();
  const observed = "reason" in row ? row : undefined;
  const comparison = observed && outputComparison(observed, history);
  const raised =
    row.ordinal > 1 &&
    ((row.applied === "medium" && row.selected === "low") ||
      (row.applied === "xhigh" && row.selected === "high") ||
      ((row.applied === "high" || row.applied === "xhigh") &&
        (row.selected === "low" || row.selected === "medium")));
  const usage = row.usage;
  const numbers = usage
    ? ([
        [gt`Input`, usage.input],
        [gt`Cached`, usage.cached],
        [gt`Output`, usage.output],
        [gt`Reasoning`, usage.reasoning],
        [
          gt`Uncached`,
          usage.cached !== undefined && usage.cached <= usage.input
            ? usage.input - usage.cached
            : undefined,
        ],
        [gt`Cache writes`, usage.written],
      ] as const)
    : [];
  return (
    <div className="space-y-3 px-3.5 py-3">
      <div className="space-y-2 rounded-xl border border-info-foreground/15 bg-info-foreground/5 p-3">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="truncate font-medium">
            {row.manualModel && <>{row.manualModel} → </>}
            {row.model}
          </span>
          <span
            className={cn(
              "shrink-0",
              row.state === "failed"
                ? "text-destructive-foreground"
                : row.state === "active"
                  ? "text-info-foreground"
                  : "text-muted-foreground",
            )}
          >
            {labels.state[row.state]}
          </span>
        </div>
        <dl className="grid grid-cols-3 gap-2 text-xs">
          {(
            [
              [gt`Selected`, level(row.selected)],
              [
                gt`Suggestion`,
                observed
                  ? observed.suggested
                    ? level(observed.suggested)
                    : gt`Keep current`
                  : "–",
              ],
              [
                row.applied
                  ? gt`Auto request`
                  : !row.manualOverride && row.ordinal > 1
                    ? gt`Chat setting`
                    : gt`Manual request`,
                level(row.applied ?? row.selected),
              ],
            ] as const
          ).map(([title, value], i) => (
            <div key={title} className="min-w-0">
              <dt className="break-words text-muted-foreground">{title}</dt>
              <dd
                className={cn(
                  "break-words text-sm font-semibold",
                  i === 2 && "text-info-foreground",
                )}
              >
                {value}
              </dd>
            </div>
          ))}
        </dl>
        {observed && <p className="text-xs leading-relaxed">{labels.why[observed.reason]}</p>}
        {observed?.onDevice !== undefined && (
          <p className="text-xs text-muted-foreground">
            {observed.onDevice
              ? gt`Classified on this Mac.`
              : gt`No local verdict. Auto used the rules.`}
          </p>
        )}
        {raised && (
          <p className="text-xs text-info-foreground">{gt`Auto raised the chat’s effort for harder work.`}</p>
        )}
        {row.singleTurn && (
          <p className="text-xs text-info-foreground">{gt`Lower effort for this answer only. The chat stays at ${{ level: level(row.selected) }}.`}</p>
        )}
        {!row.applied &&
          !row.manualOverride &&
          row.ordinal > 1 &&
          observed?.suggested &&
          observed.suggested !== row.selected && (
            <p className="text-xs text-info-foreground">{gt`Suggestion only. This prompt used the chat setting.`}</p>
          )}
        {observed?.baseline && (
          <p className="text-xs text-info-foreground">{gt`Your ratings adjusted the suggestion from ${{ before: labels.effort[observed.baseline] }} to ${{ after: labels.effort[observed.suggested ?? observed.baseline] }}.`}</p>
        )}
        {observed?.response && (
          <div
            className={cn(
              "flex items-center gap-1 text-xs",
              observed.response === "retry" ? "text-warning-foreground" : "text-info-foreground",
            )}
          >
            <MessageSquareIcon className="size-3.5" />
            {labels.response[observed.response]}
          </div>
        )}
        <div className="border-t pt-1.5 text-2xs leading-relaxed text-muted-foreground">
          {row.reportedModel && (
            <p className="break-words">
              {gt`Reported model`} · {row.reportedModel}
            </p>
          )}
          <p>{gt`The provider hasn’t confirmed the effort level.`}</p>
        </div>
      </div>
      {row.cache && <CacheReport cache={row.cache} />}
      {usage ? (
        <div className="space-y-1.5">
          <h4 className="text-xs font-medium">{gt`Main agent tokens`}</h4>
          <dl className="grid grid-cols-2 gap-1.5">
            {numbers.map(([name, n]) => (
              <div
                key={name}
                className="flex items-center justify-between gap-1 rounded-md bg-muted/60 px-2 py-1.5 text-xs"
              >
                <dt className="truncate text-muted-foreground">{name}</dt>
                <dd className="font-medium tabular-nums">{n?.toLocaleString(locale) ?? "–"}</dd>
              </div>
            ))}
          </dl>
          <p className="text-2xs text-muted-foreground">{gt`Cache writes count toward uncached input. Reasoning counts toward output.`}</p>
        </div>
      ) : (
        row.state !== "active" && (
          <p className="text-xs text-muted-foreground">{gt`Complete token counts unavailable`}</p>
        )
      )}
      {comparison && (
        <div className="space-y-0.5 text-xs">
          <Difference difference={comparison.difference} />
          <p className="text-2xs text-muted-foreground">{gt`Median output across ${{ count: comparison.count }} similar manual prompts was ${{ tokens: comparison.median.toLocaleString(locale) }} tokens.`}</p>
        </div>
      )}
      {!comparison &&
        !raised &&
        !row.singleTurn &&
        observed?.applied &&
        observed.state === "completed" &&
        (observed.manualModel || observed.selected !== observed.applied) && (
          <p className="text-xs text-muted-foreground">{gt`No comparable manual baseline for this prompt.`}</p>
        )}
      {observed && (
        <div
          className="flex flex-wrap items-center gap-1"
          role="group"
          aria-label={gt`Rate the suggestion`}
        >
          <span className="me-auto text-xs">{gt`Suggestion`}</span>
          {(
            [
              ["less", MinusIcon, gt`Too high`],
              ["right", CheckIcon, gt`Just right`],
              ["more", PlusIcon, gt`Too low`],
            ] as const
          ).map(([id, Icon, label]) => (
            <Button
              key={id}
              variant={observed.rating === id ? "default" : "outline"}
              size="xs"
              aria-pressed={observed.rating === id}
              onClick={() => rate(row.run, id)}
            >
              <Icon />
              {label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

function ThreadTitle({ threadRef, fallback }: { threadRef: ScopedThreadRef; fallback: string }) {
  const title = useQuietThreadShellSelector(threadRef, (shell) => shell?.title);
  return title || fallback;
}

function Reports({
  history,
  threadRef,
  projection,
  rate,
}: {
  history: readonly ShadowObservation[];
  threadRef: ScopedThreadRef;
  projection: ThreadOutline | null;
  rate: (id: string, rating: ShadowRating) => void;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const [picked, setPicked] = useState<string | null>(null);
  const current = history.find((row) => row.thread === threadRef.threadId);
  const excerpts = new Map<string, string>();
  for (const message of projection?.messages.slice(-64) ?? []) {
    if (
      message.runId &&
      message.role === "user" &&
      message.createdBy === "user" &&
      !excerpts.has(message.runId)
    ) {
      const excerpt = message.text
        .slice(0, 96)
        .split(/<assistant_citations>|<t3_context\b/, 1)[0]!
        .trim();
      if (excerpt) excerpts.set(message.runId, excerpt);
    }
  }
  const focus = history.find((row) => row.run === picked) ?? current ?? history[0];
  if (!focus)
    return (
      <p className="px-4 py-6 text-center text-sm text-muted-foreground">{gt`Send a prompt to see a suggestion here.`}</p>
    );
  return (
    <>
      <Summary history={history} />
      <Report row={focus} history={history} rate={rate} />
      <div className="border-t">
        <div className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-muted-foreground">
          <HistoryIcon className="size-3.5" />
          {gt`Project history`}
          <span className="ms-auto tabular-nums">{history.length} / 500</span>
          <Button
            variant="outline"
            size="xs"
            onClick={() => exportBenchmarks(history)}
          >{gt`Export JSON`}</Button>
        </div>
        <div className="max-h-40 overflow-y-auto overscroll-contain px-2 pb-2">
          {history.slice(0, 50).map((row) => (
            <button
              key={row.run}
              type="button"
              aria-pressed={row === focus}
              onClick={() => setPicked(row === current ? null : row.run)}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-accent/60 aria-pressed:bg-accent"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">
                  {excerpts.get(row.run) ?? (
                    <ThreadTitle
                      threadRef={{ environmentId: threadRef.environmentId, threadId: row.thread }}
                      fallback={row.model}
                    />
                  )}
                </span>
                <span className="block truncate text-2xs text-muted-foreground">
                  #{row.ordinal} ·{" "}
                  {new Date(row.at).toLocaleString(locale, {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </span>
              </span>
              {row.state === "failed" || row.response === "retry" ? (
                <CircleAlertIcon
                  aria-label={row.state === "failed" ? gt`Failed` : gt`Problem reported`}
                  className="size-3.5 shrink-0 text-warning-foreground"
                />
              ) : (
                row.rating && (
                  <CheckIcon aria-label={gt`Rated`} className="size-3 text-success-foreground" />
                )
              )}
              <Choice row={row} />
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

export function ShadowMode({
  scope,
  provider,
  model,
  threadRef,
  projection,
}: {
  scope: string;
  provider: ProviderInstanceEntry | null;
  model: string | null;
  threadRef: ScopedThreadRef;
  projection: ThreadOutline | null;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { history, rate, enable, resetCache } = use(EffortContext)!;
  const [auto, setAuto] = useAutoEffort(scope);
  const picker = use(EffortPickerContext);
  const label = gt`Shadow Mode`;
  const enabled = !!history && auto.enabled;
  const selectedModel =
    provider?.models.find((m) => m.slug === model) ??
    (model === null
      ? (provider?.models.find((m) => m.isDefault) ?? provider?.models[0])
      : undefined);
  const available =
    provider?.status === "ready" &&
    !provider.snapshot.modelsRetained &&
    supportsAutoEffort(selectedModel);
  const balanced = available && supportsBalancedEffort(selectedModel);
  const paused =
    enabled &&
    provider &&
    selectedModel &&
    cachePaused(history, provider.instanceId, selectedModel.slug);
  const choices =
    enabled && open && balanced && provider
      ? quickChoices(threadRef.environmentId, provider, model)
      : [];
  const items = [
    { value: "", label: gt`Current model` },
    ...choices.map((m) => ({ value: m.slug, label: m.name })),
  ];
  const quick =
    auto.quick &&
    auto.quick.instance === provider?.instanceId &&
    choices.some((m) => m.slug === auto.quick?.slug)
      ? auto.quick.slug
      : "";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        label={enabled ? gt`Auto reasoning` : label}
        disabled={open}
        side="bottom"
        render={<span className="flex shrink-0 [-webkit-app-region:no-drag]" />}
      >
        <PopoverTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={label}
              data-pressed={open || undefined}
            />
          }
        >
          <GaugeIcon
            className={cn(
              "size-4",
              enabled && available && "text-info-foreground",
              paused && "text-warning-foreground",
              history === false && "text-muted-foreground",
            )}
          />
        </PopoverTrigger>
      </SharedTooltipTrigger>
      <PopoverPopup align="end" side="bottom" width="lg" padding="none" touchBackdrop>
        <div className="flex max-h-[min(40rem,var(--available-height,40rem))] flex-col overflow-y-auto overscroll-contain">
          <div className="space-y-1.5 border-b px-3.5 py-3">
            <div className="flex items-center gap-2">
              <GaugeIcon className="size-4 text-info-foreground" />
              <PopoverTitle>{label}</PopoverTitle>
              <div className="ms-auto">
                <Switch
                  checked={history !== false}
                  aria-label={label}
                  size="sm"
                  onCheckedChange={(checked) => {
                    if (!checked) {
                      setAuto({ enabled: false });
                      picker?.save(null);
                    }
                    enable(checked);
                  }}
                />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              {enabled
                ? gt`Local suggestions stay on. No extra subscription usage for routing.`
                : gt`Local suggestions only. No model changes or extra tokens.`}
            </p>
            {history && (
              <div className="mt-3 space-y-1 border-t pt-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">
                    {gt`Auto reasoning`}{" "}
                    {enabled && balanced && (
                      <span className="text-xs text-muted-foreground">· {gt`Balanced`}</span>
                    )}
                  </span>
                  <Switch
                    checked={enabled}
                    size="sm"
                    aria-label={gt`Auto reasoning`}
                    onCheckedChange={(checked) => {
                      setAuto({ ...auto, enabled: checked });
                      if (!checked) picker?.save(null);
                    }}
                  />
                </div>
                {open && <DraftEffort instance={provider?.instanceId} model={selectedModel} />}
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {paused
                    ? gt`Low cache reuse twice. Automatic reductions are paused for this model.`
                    : balanced
                      ? gt`Auto can lower effort for quick questions and explanations, then restore it for harder work.`
                      : available
                        ? gt`Auto picks the starting effort and only raises it for harder work. Changes may rebuild the cache.`
                        : gt`No compatible effort control is available. Suggestions only.`}
                </p>
                {enabled && available && window.desktopBridge?.classifyTask && (
                  <div className="mt-3 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium">{gt`On-device review`}</span>
                      <Switch
                        size="sm"
                        checked={auto.judge === true}
                        aria-label={gt`On-device review`}
                        onCheckedChange={(judge) => setAuto({ ...auto, judge })}
                      />
                    </div>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {gt`When the rules are unsure, Apple Intelligence can check the current prompt. Chat history stays out.`}
                    </p>
                  </div>
                )}
                {paused && provider && selectedModel && (
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => resetCache(provider.instanceId, selectedModel.slug)}
                  >{gt`Resume automatic reductions`}</Button>
                )}
                {enabled && !paused && choices.length > 0 && provider && (
                  <>
                    <div className="flex min-w-0 items-center justify-between gap-2 text-xs font-medium">
                      {gt`Quick model`}
                      <Select
                        items={items}
                        value={quick}
                        onValueChange={(value) => {
                          if (value === null) return;
                          setAuto(
                            value
                              ? {
                                  ...auto,
                                  enabled: true,
                                  quick: { instance: provider.instanceId, slug: value },
                                }
                              : { enabled: true, ...(auto.judge ? { judge: true } : {}) },
                          );
                        }}
                      >
                        <SelectTrigger
                          variant="ghost"
                          size="compact"
                          aria-label={gt`Quick model`}
                          className="max-w-48"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectPopup>
                          {items.map((item) => (
                            <SelectItem key={item.value} value={item.value}>
                              {item.label}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                    {quick && (
                      <p className="text-2xs text-warning-foreground">{gt`Switching models can rebuild the cache. Choose Current model to change only effort.`}</p>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
          {history && (
            <Reports history={history} threadRef={threadRef} projection={projection} rate={rate} />
          )}
          <p className="border-t px-3.5 py-2.5 text-2xs leading-relaxed text-muted-foreground">
            {history
              ? gt`Shows 50 recent turns. Up to 500 are saved locally per project without prompt text. Turning Shadow Mode off clears them.`
              : gt`Shadow Mode is off for this project.`}
          </p>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
