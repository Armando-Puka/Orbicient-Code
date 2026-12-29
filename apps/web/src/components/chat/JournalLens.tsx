import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import {
  type JournalRoadmap,
  type JournalChoice,
  JournalSelection,
} from "@t3tools/contracts/journalLens";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import {
  ChevronsUpDownIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleHelpIcon,
  Clock3Icon,
  EyeIcon,
  LayersIcon,
  HistoryIcon,
} from "lucide-react";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useNowAfterDeadlines } from "~/hooks/useDeadline";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { cn } from "~/lib/utils";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentQuery } from "~/state/query";
import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxTrigger,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxList,
  ComboboxItem,
  ComboboxEmpty,
} from "../ui/combobox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";

const Selection = Schema.NullOr(JournalSelection);
type ReportedPiece = JournalRoadmap["checkpoints"][number]["pieces"][number];
type Piece = Omit<ReportedPiece, "status"> & { status: ReportedPiece["status"] | "stale" };
const statuses = {
  blocked: [0, CircleAlertIcon, "text-destructive-foreground"],
  review: [1, EyeIcon, "text-chat-decision"],
  working: [2, CircleDotIcon, "text-info-foreground"],
  stale: [3, Clock3Icon, "text-warning-foreground"],
  todo: [4, CircleDashedIcon, "text-muted-foreground"],
  unreported: [5, CircleHelpIcon, "text-muted-foreground"],
  done: [6, CircleCheckIcon, "text-success-foreground"],
} as const;

function staleAt(piece: ReportedPiece) {
  return piece.updatedAt ? Date.parse(piece.updatedAt) + 15 * 60_000 : 0;
}

function ReportTime({ value }: { value: string }) {
  const locale = useFormattingLocale();
  const date = new Date(value);
  return (
    <time dateTime={value} aria-label={date.toLocaleString(locale)}>
      {date.toLocaleString(locale, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })}
    </time>
  );
}

function labelForChoice(choice: JournalChoice) {
  return [choice.title, choice.feature, choice.task, choice.id].filter(Boolean).join(" ");
}

function Picker({
  choices,
  selected,
  onSelect,
  project,
}: {
  choices: readonly JournalChoice[];
  selected: JournalChoice | null;
  onSelect: (choice: JournalSelection) => void;
  project: string;
}) {
  const gt = useGT();
  const items = choices.toSorted(
    (a, b) =>
      Number(!!a.archived) - Number(!!b.archived) ||
      a.feature.localeCompare(b.feature) ||
      a.title.localeCompare(b.title),
  );
  return (
    <Combobox
      items={items}
      autoHighlight
      value={selected}
      isItemEqualToValue={(a, b) => a.id === b.id && a.feature === b.feature}
      itemToStringLabel={labelForChoice}
      onValueChange={(item) => {
        if (item) onSelect({ id: item.id, feature: item.feature });
      }}
    >
      <ComboboxTrigger aria-label={gt`Choose roadmap`} className="block w-full">
        <span className="group flex w-full cursor-pointer items-center gap-3 rounded-xl px-2.5 py-2 text-left hover:bg-accent/60">
          <span className="min-w-0 flex-1">
            <span className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
              <LayersIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="truncate">
                {[
                  project,
                  selected?.feature !== selected?.title &&
                    selected?.feature !== project &&
                    selected?.feature,
                  selected?.task,
                  selected?.archived && gt`Archived`,
                ]
                  .filter(Boolean)
                  .join("  /  ")}
              </span>
            </span>
            <span className="line-clamp-2 text-base leading-tight font-semibold tracking-tight wrap-anywhere">
              {selected?.title ?? gt`Choose roadmap`}
            </span>
          </span>
          <ChevronsUpDownIcon
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground"
          />
        </span>
      </ComboboxTrigger>
      <ComboboxPopup>
        <ComboboxSearchInput placeholder={gt`Search features and roadmaps`} />
        <ComboboxEmpty>{gt`No matches found.`}</ComboboxEmpty>
        <ComboboxList>
          {(item: JournalChoice) => (
            <ComboboxItem key={JSON.stringify([item.feature, item.id])} value={item} hideIndicator>
              <span className="min-w-0 flex-1 py-0.5">
                <span className="block truncate text-sm font-medium">{item.title}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {[item.feature, item.task, item.archived && gt`Archived`]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              {selected?.id === item.id && selected.feature === item.feature && (
                <CheckIcon className="size-4 text-info-foreground" aria-hidden />
              )}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

function useLabels() {
  const gt = useGT();
  return {
    blocked: gt`Blocked`,
    stale: gt`Stale`,
    review: gt`Needs review`,
    working: gt`Working`,
    done: gt`Done`,
    todo: gt`To do`,
    unreported: gt`Status not recorded`,
  };
}

function Ring({ done, total }: { done: number; total: number }) {
  const percent = Math.round((done / total) * 100);
  return (
    <span
      className={cn(
        "relative grid size-14 shrink-0 place-items-center",
        done === total ? "text-success-foreground" : "text-info-foreground",
      )}
      aria-hidden
    >
      <svg
        viewBox="0 0 48 48"
        className="absolute inset-0 size-full -rotate-90"
        fill="none"
        stroke="currentColor"
        strokeWidth="4"
      >
        <circle cx="24" cy="24" r="21" opacity="0.14" />
        {done > 0 && (
          <circle
            cx="24"
            cy="24"
            r="21"
            pathLength="100"
            strokeDasharray={`${(done / total) * 100} 100`}
            strokeLinecap="round"
            className="motion-safe:transition-[stroke-dasharray] motion-safe:duration-300"
          />
        )}
      </svg>
      <span className="text-sm font-semibold tracking-tight tabular-nums">
        {percent}
        <span className="text-2xs">%</span>
      </span>
    </span>
  );
}

function PieceDetails({ piece }: { piece: Piece }) {
  const labels = useLabels();
  return (
    <div className="space-y-1.5 pb-2.5 text-xs wrap-anywhere select-text">
      {piece.note && <p className="leading-relaxed whitespace-pre-wrap">{piece.note}</p>}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted-foreground">
        <span className={cn("font-medium", statuses[piece.status][2])}>{labels[piece.status]}</span>
        <span className="font-mono">{piece.id}</span>
        {piece.actor && <span>{piece.actor}</span>}
        {piece.updatedAt && <ReportTime value={piece.updatedAt} />}
      </div>
    </div>
  );
}

function Checkpoint({ title, pieces }: { title: string; pieces: readonly Piece[] }) {
  const labels = useLabels();
  const highlighted = pieces.reduce((a, b) =>
    statuses[a.status][0] <= statuses[b.status][0] ? a : b,
  );
  const [, Icon, tone] = statuses[highlighted.status];
  const done = pieces.filter((p) => p.status === "done").length;
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex w-full items-center gap-2.5 rounded-lg px-2 py-2.5 text-left hover:bg-accent/60">
        <Icon aria-label={labels[highlighted.status]} className={cn("size-4 shrink-0", tone)} />
        <span
          className={cn(
            "flex-1 text-sm leading-5 font-medium wrap-anywhere",
            done === pieces.length && "text-muted-foreground",
          )}
        >
          {title}
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {done}/{pieces.length}
        </span>
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground group-aria-expanded:rotate-90"
        />
      </CollapsibleTrigger>
      <CollapsiblePanel animate={false}>
        <div className="mb-1 ml-4 border-l pl-2">
          {pieces.map((piece) => {
            const [, Symbol, tint] = statuses[piece.status];
            return (
              <Collapsible key={piece.id}>
                <CollapsibleTrigger className="group flex w-full items-start gap-2 rounded-md px-2 py-2 text-left hover:bg-accent/60">
                  <Symbol
                    className={cn("mt-0.5 size-3.5 shrink-0", tint)}
                    aria-label={labels[piece.status]}
                  />
                  <span className="flex-1 text-xs leading-4.5 wrap-anywhere">{piece.title}</span>
                  <ChevronRightIcon
                    aria-hidden
                    className="mt-0.5 size-3 shrink-0 text-muted-foreground group-aria-expanded:rotate-90"
                  />
                </CollapsibleTrigger>
                <CollapsiblePanel animate={false}>
                  <div className="pr-2 pl-7.5">
                    <PieceDetails piece={piece} />
                  </div>
                </CollapsiblePanel>
              </Collapsible>
            );
          })}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

function Roadmap({ report }: { report: JournalRoadmap }) {
  const gt = useGT();
  const labels = useLabels();
  const now = useNowAfterDeadlines(
    report.checkpoints.flatMap((c) => c.pieces.filter((p) => p.status === "working").map(staleAt)),
  );
  const checkpoints = report.checkpoints.map((c) => ({
    ...c,
    pieces: c.pieces.map((piece): Piece =>
      piece.status === "working" && staleAt(piece) <= now ? { ...piece, status: "stale" } : piece,
    ),
  }));
  const pieces = checkpoints.flatMap((c) => c.pieces);
  const done = pieces.filter((p) => p.status === "done").length;
  const current = pieces.reduce((best, next) => {
    if (best.status === "done" && next.status === "done")
      return (next.updatedAt ?? "") >= (best.updatedAt ?? "") ? next : best;
    return statuses[next.status][0] < statuses[best.status][0] ? next : best;
  });
  const [, Icon, tone] = statuses[current.status];
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-1 pb-2">
        <div className={cn("mb-3 rounded-xl", tone)}>
          <div className="overflow-hidden rounded-[inherit] bg-current/6 ring-1 ring-current/12 ring-inset">
            <Collapsible key={current.id}>
              <CollapsibleTrigger className="group flex w-full items-center gap-3 px-3 py-3 text-left hover:bg-current/4">
                <Ring done={done} total={pieces.length} />
                <span className="min-w-0 flex-1">
                  <span className="mb-1 flex items-center gap-1.5 text-xs font-semibold">
                    <Icon aria-hidden className="size-3.5" />
                    {labels[current.status]}
                  </span>
                  <span className="line-clamp-2 text-sm leading-snug font-medium wrap-anywhere text-popover-foreground">
                    {current.title}
                  </span>
                </span>
                <ChevronRightIcon
                  aria-hidden
                  className="size-3.5 shrink-0 group-aria-expanded:rotate-90"
                />
              </CollapsibleTrigger>
              <CollapsiblePanel animate={false}>
                <div className="px-3 text-popover-foreground">
                  <PieceDetails piece={current} />
                </div>
              </CollapsiblePanel>
            </Collapsible>
          </div>
        </div>
        <div className="flex items-baseline justify-between gap-1 px-2 py-1 text-xs text-muted-foreground">
          <h3 className="font-medium">{gt`Checkpoints`}</h3>
          <span className="tabular-nums">
            {gt`${{ done }} of ${{ total: pieces.length }} done`}
          </span>
        </div>
        <div className="divide-y divide-border/60">
          {checkpoints.map((c) => (
            <Checkpoint key={c.id} title={c.title} pieces={c.pieces} />
          ))}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 border-t px-4 py-2.5 text-2xs text-muted-foreground">
        <HistoryIcon aria-hidden className="size-3.5" />
        {gt`Last report`}
        <span className="ml-auto">
          <ReportTime value={report.updatedAt} />
        </span>
      </div>
    </>
  );
}

export function JournalReports({ project }: { project: EnvironmentProject }) {
  const gt = useGT();
  const { environmentId, id: projectId } = project;
  const [focus, setFocus] = useLocalStorage(
    `orbicient:journal-lens:${JSON.stringify([environmentId, projectId])}`,
    null,
    Selection,
  );
  const access = useFilesystemReadAccess(environmentId);
  const { data, error, refresh } = useEnvironmentQuery(
    access.canReadFiles
      ? projectEnvironment.journalLens({ environmentId, input: { projectId, focus } })
      : null,
  );
  if (
    error ||
    access.error ||
    (!access.canReadFiles && !access.isPending) ||
    data?.state === "unreadable"
  ) {
    return (
      <div role="alert" className="space-y-3 p-4">
        <p>{access.error ?? gt`Could not read this project’s journal.`}</p>
        {access.canReadFiles && (
          <Button size="sm" variant="outline" onClick={refresh}>{gt`Retry`}</Button>
        )}
      </div>
    );
  }
  if (!data) return <p role="status" className="p-4">{gt`Loading…`}</p>;
  if (data.state === "missing")
    return <p className="p-4">{gt`This project has no linked journal.`}</p>;
  const choices = data.choices ?? data.roadmaps;
  const selected = focus
    ? data.roadmaps.find((r) => r.id === focus.id && r.feature === focus.feature)
    : data.roadmaps[0];
  return (
    <>
      {data.skipped > 0 && (
        <p
          role="status"
          className="px-4 pt-2 text-warning-foreground"
        >{gt`Some roadmaps could not be loaded.`}</p>
      )}
      {choices.length === 0 && data.skipped === 0 && <p className="p-4">{gt`No roadmaps yet.`}</p>}
      {choices.length > 0 && (
        <div className="shrink-0 px-2.5 pt-1.5 pb-0.5">
          <Picker
            project={project.title}
            choices={choices}
            selected={selected ?? null}
            onSelect={setFocus}
          />
        </div>
      )}
      {selected ? (
        <Roadmap key={JSON.stringify([selected.feature, selected.id])} report={selected} />
      ) : (
        choices.length > 0 && (
          <p className="p-4 text-muted-foreground">{gt`This roadmap is unavailable. Choose another roadmap.`}</p>
        )
      )}
    </>
  );
}
