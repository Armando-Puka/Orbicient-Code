import type { ServerProviderSkill } from "@t3tools/contracts/server";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import { useGT } from "gt-react";
import { BlocksIcon, HistoryIcon, PinIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";

import { searchProviderSkills } from "../../providerSkillSearch";
import { Button } from "../ui/button";
import { CheckboxMark } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { frequentSkills, usePinnedSkills, useSkillHistory } from "./skillHistory";
import { matchesSkillTopic, mentionedSkills, pickableSkills, skillWarning } from "./skillLibrary";
import { cn } from "~/lib/utils";

interface SkillPickerProps {
  scope: string;
  skills: readonly ServerProviderSkill[];
  prompt: string;
  scanning: boolean;
  commands: boolean;
  onRefresh: () => void;
  onAdd: (names: readonly string[], prompt: string) => boolean;
}

export function SkillPicker(props: SkillPickerProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) props.onRefresh();
      }}
    >
      <PopoverTrigger
        render={
          <Button variant="ghost" size="icon-sm" title={gt`Skills`} aria-label={gt`Skills`} />
        }
      >
        <BlocksIcon className="size-4" />
      </PopoverTrigger>
      <PopoverPopup
        align="end"
        side="top"
        collisionAvoidance={{ side: "flip", align: "shift", fallbackAxisSide: "none" }}
        width="lg"
        padding="none"
        initialFocus={search}
        touchBackdrop
        onKeyDown={(event) => {
          // Portal events bubble to the composer, where Enter sends the current draft.
          if (event.key !== "Escape") event.stopPropagation();
        }}
      >
        <SkillLibrary {...props} search={search} close={() => setOpen(false)} />
      </PopoverPopup>
    </Popover>
  );
}

function SkillLibrary({
  scope,
  skills,
  prompt,
  scanning,
  commands,
  onAdd,
  close,
  search,
}: SkillPickerProps & {
  search: React.RefObject<HTMLInputElement | null>;
  close: () => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(40);
  const [selection, setSelection] = useState<readonly string[]>([]);
  const [pins, setPins] = usePinnedSkills(scope);
  const [history, setHistory] = useSkillHistory(scope);
  const [showHistory, setShowHistory] = useState(false);
  const catalog = commands ? skills : pickableSkills(skills);
  const inDraft = mentionedSkills(prompt, catalog, commands);
  const blocked = commands && prompt.trimStart().startsWith("/");
  const selected = selection.filter(
    (name) => !inDraft.has(name) && catalog.some((skill) => skill.name === name),
  );
  const counts = frequentSkills(history);
  const words = new Set(prompt.toLowerCase().split(/[^a-z0-9]+/));
  const matches = new Set(
    catalog.filter((skill) => matchesSkillTopic(skill, words)).map((skill) => skill.name),
  );
  const rank = (name: string) =>
    pins.includes(name) ? 0 : matches.has(name) ? 1 : (counts.get(name) ?? 0) >= 3 ? 2 : 3;
  const results = query.trim()
    ? searchProviderSkills(catalog, query)
    : catalog.toSorted((a, b) => rank(a.name) - rank(b.name));
  const toggle = (name: string) =>
    setSelection(
      selected.includes(name)
        ? selected.filter((id) => id !== name)
        : commands
          ? [name]
          : [...selected, name],
    );
  const warning = selected.length ? skillWarning([...inDraft, ...selected], prompt) : null;
  const advice = {
    cleanup: gt`Cleanup can remove work still in progress. Save deslop for a separate pass after the changes are ready.`,
    review: gt`These reviews may repeat work. Give each a different scope or run a second opinion in a fresh thread.`,
    design: gt`Design rules may conflict. Pick a lead skill and tell the others which details to refine.`,
    many: gt`Several skills can crowd this thread. Consider splitting the work into stages.`,
  };

  return (
    <div
      className={cn(
        "flex max-h-[min(32rem,var(--available-height,32rem))] flex-col overflow-y-auto text-sm",
        catalog.length > 6 && !showHistory && "h-[min(32rem,var(--available-height,32rem))]",
      )}
    >
      <div className="flex items-center gap-2 px-3 pt-2 pb-1.5">
        <BlocksIcon className="size-4 text-muted-foreground" />
        <PopoverTitle>{commands ? gt`Skills and commands` : gt`Skills`}</PopoverTitle>
        <span className="text-xs text-muted-foreground tabular-nums">{catalog.length}</span>
        <div className="ms-auto">
          <Button
            size="icon-sm"
            variant={showHistory ? "outline" : "ghost-muted"}
            aria-pressed={showHistory}
            aria-label={gt`Local skill history`}
            title={gt`Local skill history`}
            onClick={() => setShowHistory(!showHistory)}
          >
            <HistoryIcon />
          </Button>
        </div>
      </div>
      {showHistory ? (
        <div className="grid gap-3 px-3 pb-3">
          <label className="flex items-center justify-between gap-3">
            {gt`Local skill history`}
            <Switch
              size="sm"
              checked={history !== false}
              onCheckedChange={(enabled) => setHistory(enabled ? [] : false)}
            />
          </label>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {gt`Keep skill names and turn IDs for up to 50 observed turns on this device, for this project and provider. Turning this off clears the history.`}
          </p>
          {counts.size > 0 ? (
            <>
              <div className="max-h-52 overflow-auto">
                {[...counts]
                  .toSorted((a, b) => b[1] - a[1])
                  .map(([name, count]) => (
                    <div key={name} className="flex items-center gap-2 border-t py-1.5 text-xs">
                      <span className="min-w-0 flex-1 wrap-anywhere">{name}</span>
                      <span className="text-muted-foreground tabular-nums">{count}</span>
                    </div>
                  ))}
              </div>
              <p className="text-xs text-muted-foreground">{gt`Counts include requests and tool calls, once per turn. Frequent skills move up the list.`}</p>
            </>
          ) : null}
          <div className="flex justify-end gap-2">
            {counts.size > 0 ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setHistory([])}
              >{gt`Clear history`}</Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              onClick={() => setShowHistory(false)}
            >{gt`Back`}</Button>
          </div>
        </div>
      ) : (
        <>
          <div className="px-3 pb-2">
            <Input
              ref={search}
              type="search"
              placeholder={gt`Search skills`}
              aria-label={gt`Search skills`}
              value={query}
              onValueChange={(value) => {
                setQuery(value);
                setLimit(40);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                const first = results[0];
                if (!blocked && first && !inDraft.has(first.name)) toggle(first.name);
              }}
            />
          </div>
          <div
            className="min-h-16 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-1.5"
            key={query}
          >
            {results.length ? (
              results.slice(0, limit).map((skill) => {
                const { name } = skill;
                const pinned = pins.includes(name);
                const added = inDraft.has(name);
                const checked = selected.includes(name);
                const label = formatProviderSkillDisplayName(skill);
                const detail = skill.shortDescription ?? skill.description ?? name;
                const pinLabel = pinned ? gt`Unpin` : gt`Pin`;
                const badge = added
                  ? gt`In draft`
                  : matches.has(name)
                    ? gt`Draft match`
                    : (counts.get(name) ?? 0) >= 3
                      ? gt`Frequent`
                      : null;
                return (
                  <div
                    key={name}
                    className={cn(
                      "flex items-center gap-1 rounded-md pe-1 hover:bg-accent/60",
                      checked && "bg-accent",
                    )}
                  >
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={checked || added}
                            aria-label={label}
                            disabled={added || blocked}
                            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md p-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60"
                            onClick={() => toggle(name)}
                          />
                        }
                      >
                        <CheckboxMark checked={checked || added} />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-medium">{label}</span>
                            {badge ? (
                              <span className="shrink-0 text-2xs text-muted-foreground">
                                {badge}
                              </span>
                            ) : null}
                          </span>
                          <span className="line-clamp-2 text-xs leading-4 text-muted-foreground">
                            {detail}
                          </span>
                        </span>
                      </TooltipTrigger>
                      <TooltipPopup side="left">
                        <strong>{name}</strong>
                        {skill.description || skill.shortDescription ? (
                          <div>{skill.description ?? skill.shortDescription}</div>
                        ) : null}
                      </TooltipPopup>
                    </Tooltip>
                    <Button
                      size="icon-xs"
                      variant={pinned ? "ghost" : "ghost-muted"}
                      title={pinLabel}
                      aria-label={pinLabel + " " + label}
                      aria-pressed={pinned}
                      onClick={() =>
                        setPins((current) =>
                          current.includes(name)
                            ? current.filter((id) => id !== name)
                            : [...current, name],
                        )
                      }
                    >
                      <PinIcon className={pinned ? "fill-current" : undefined} />
                    </Button>
                  </div>
                );
              })
            ) : (
              <div className="p-3 text-center text-xs text-muted-foreground">
                {scanning ? gt`Searching workspace skills...` : gt`No matching skills`}
              </div>
            )}
            {results.length > limit ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setLimit(limit + 40)}
              >{gt`Show more`}</Button>
            ) : null}
          </div>
          <div className="grid shrink-0 gap-2 border-t p-3">
            {selected.length ? (
              <div className="flex max-h-20 flex-wrap gap-1 overflow-auto">
                {selected.map((name) => (
                  <Button
                    key={name}
                    size="xs"
                    variant="outline"
                    className="max-w-full"
                    onClick={() => toggle(name)}
                  >
                    <span className="truncate">{name}</span>
                    <XIcon />
                  </Button>
                ))}
              </div>
            ) : null}
            {warning ? (
              <div role="alert" className="flex gap-2 text-xs leading-4 text-warning-foreground">
                <TriangleAlertIcon className="size-4 shrink-0" />
                {advice[warning]}
              </div>
            ) : null}
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">
                {blocked
                  ? gt`Remove the existing command first.`
                  : commands
                    ? gt`Claude accepts one command at the start of a draft.`
                    : gt`Adds mentions to this draft only.`}
              </span>
              <Button
                size="sm"
                disabled={blocked || !selected.length}
                onClick={() => {
                  if (onAdd(selected, prompt)) close();
                }}
              >
                {warning ? gt`Add anyway` : gt`Add to draft`}
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
