import { ALONG_VOICES, type ScopedThreadRef } from "@orbicient/contracts";
import { useGT } from "gt-react";
import {
  AudioLinesIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  SquareIcon,
  Volume2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  configureAlong,
  localVoices,
  readAlong,
  skipAlong,
  stopAlong,
  toggleAlong,
  useAlong,
} from "~/lib/along";
import {
  observeSelectionActions,
  resolveSelectionActionPosition,
  type SelectionActionPoint,
} from "~/lib/selectionActions";
import { captureAssistantTextSelection } from "~/lib/assistantTextSelection";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Select, SelectTrigger, SelectItem, SelectPopup, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";

const READER_NAME = "Along";

function Choice({
  label,
  value,
  items,
  onChange,
}: {
  label: string;
  value: string;
  items: { label: string; value: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      {label}
      <Select
        items={items}
        value={value}
        onValueChange={(next) => {
          if (next) onChange(next);
        }}
      >
        <SelectTrigger variant="ghost" size="compact" aria-label={label} className="max-w-36">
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
  );
}

function AlongSettings({ reply, onRead }: { reply: HTMLElement | null; onRead: () => void }) {
  const gt = useGT();
  const { settings } = useAlong();
  const [voices, setVoices] = useState(localVoices);
  // oxlint-disable-next-line orbicient/no-unreasoned-state-sync -- browsers publish installed voices asynchronously
  useEffect(() => {
    const refresh = () => setVoices(localVoices());
    window.speechSynthesis?.addEventListener("voiceschanged", refresh);
    return () => window.speechSynthesis?.removeEventListener("voiceschanged", refresh);
  }, []);
  const choices = window.desktopBridge?.along
    ? Object.entries(ALONG_VOICES).map(([value, label]) => ({ value, label }))
    : voices.map((voice) => ({ value: voice.voiceURI, label: voice.name }));
  const voice =
    choices.find((item) => item.value === settings.voice) ??
    choices.find((item) => item.value === voices.find((v) => v.default)?.voiceURI) ??
    choices[0];
  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="flex items-center gap-2 font-medium">
        <AudioLinesIcon className="size-4 text-warning-foreground" />
        {READER_NAME}
      </div>
      <div className="flex flex-col gap-1">
        {voice ? (
          <Choice
            label={gt`Voice`}
            value={voice.value}
            items={choices}
            onChange={(value) => configureAlong({ voice: value })}
          />
        ) : (
          <p className="text-xs text-muted-foreground">{gt`No local voice available`}</p>
        )}
        <Choice
          label={gt`Speed`}
          value={String(settings.rate)}
          items={[0.75, 1, 1.25, 1.5, 1.75, 2].map((rate) => ({
            value: String(rate),
            label: rate + "×",
          }))}
          onChange={(value) => configureAlong({ rate: Number(value) })}
        />
      </div>
      <div className="flex flex-col gap-3 border-t pt-3">
        <label className="flex items-center justify-between gap-2">
          {gt`Focus`}
          <Switch
            size="sm"
            checked={settings.focus}
            onCheckedChange={(focus) => configureAlong({ focus })}
          />
        </label>
        <label className="flex items-center justify-between gap-2">
          {gt`Follow along`}
          <Switch
            size="sm"
            checked={settings.follow}
            onCheckedChange={(follow) => configureAlong({ follow })}
          />
        </label>
      </div>
      {reply && voice ? (
        <Button
          size="sm"
          onClick={() => {
            readAlong(reply);
            onRead();
          }}
        >
          <PlayIcon />
          {gt`Read reply`}
        </Button>
      ) : null}
    </div>
  );
}

export function AlongControl({ threadRef }: { threadRef: ScopedThreadRef | null }) {
  const [open, setOpen] = useState(false);
  const [reply, setReply] = useState<HTMLElement | null>(null);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next)
          setReply(
            [
              ...document.querySelectorAll<HTMLElement>("[data-assistant-citation-source]"),
            ].findLast(
              (element) =>
                element.dataset.assistantCitationThread === threadRef?.threadId &&
                element.dataset.assistantCitationEnvironment === threadRef?.environmentId &&
                element.getClientRects().length > 0,
            ) ?? null,
          );
        else setReply(null);
        setOpen(next);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0 [-webkit-app-region:no-drag]"
            title={READER_NAME}
            aria-label={READER_NAME}
          />
        }
      >
        <AudioLinesIcon className="size-4" />
      </PopoverTrigger>
      <PopoverPopup align="end" width="sm">
        <AlongSettings reply={reply} onRead={() => setOpen(false)} />
      </PopoverPopup>
    </Popover>
  );
}

function AlongPlayer() {
  const gt = useGT();
  const { playback } = useAlong();
  if (!playback) return null;
  const failed = playback.status === "failed";
  const pause = playback.paused ? gt`Resume` : gt`Pause`;
  return (
    <div
      className="surface-glass fixed top-12 right-3 z-50 flex max-w-[calc(100vw-1.5rem)] items-center gap-1 rounded-full border border-border/60 p-1 pl-3 shadow-md"
      role="group"
      aria-label={READER_NAME}
    >
      <AudioLinesIcon className="mr-1 size-4 shrink-0 text-warning-foreground" />
      {failed ? (
        <span role="alert" className="text-xs">{gt`Could not play the local voice`}</span>
      ) : (
        <>
          <Button
            variant="ghost"
            size="icon-xs-pill"
            aria-label={gt`Previous sentence`}
            title={gt`Previous sentence`}
            disabled={!playback.sentence}
            onClick={() => skipAlong(-1)}
          >
            <SkipBackIcon />
          </Button>
          <Button size="icon-sm-pill" aria-label={pause} title={pause} onClick={toggleAlong}>
            {playback.paused ? <PlayIcon /> : <PauseIcon />}
          </Button>
          <Button
            variant="ghost"
            size="icon-xs-pill"
            aria-label={gt`Next sentence`}
            title={gt`Next sentence`}
            disabled={playback.sentence + 1 >= playback.count}
            onClick={() => skipAlong(1)}
          >
            <SkipForwardIcon />
          </Button>
          <span className="px-1 text-xs text-muted-foreground tabular-nums">
            {playback.status === "loading" ? "…" : playback.sentence + 1 + " / " + playback.count}
          </span>
        </>
      )}
      <Button
        variant="ghost"
        size="icon-xs-pill"
        aria-label={failed ? gt`Close` : gt`Stop`}
        title={failed ? gt`Close` : gt`Stop`}
        onClick={stopAlong}
      >
        {failed ? <XIcon /> : <SquareIcon />}
      </Button>
    </div>
  );
}

function SelectionRead() {
  const gt = useGT();
  const ref = useRef<HTMLButtonElement>(null);
  const [selection, setSelection] = useState<{
    root: HTMLElement;
    range: Range;
    position: SelectionActionPoint;
  } | null>(null);
  // oxlint-disable-next-line orbicient/no-unreasoned-state-sync -- tracks native selections outside the assistant citation toolbar
  useEffect(() => {
    const actions = observeSelectionActions({
      element: document.body,
      getActionElement: () => ref.current,
      immediateMultiClick: true,
      onDismiss: () => setSelection(null),
      onSelection: (pointer) => {
        const selected = window.getSelection();
        const range = selected?.rangeCount && !selected.isCollapsed ? selected.getRangeAt(0) : null;
        const common = range?.commonAncestorContainer;
        const root = common instanceof HTMLElement ? common : common?.parentElement;
        if (
          !range ||
          !root ||
          root.closest(
            "input,textarea,select,button,[contenteditable],[aria-hidden=true],[data-assistant-citation-source]",
          ) ||
          !selected?.toString().trim()
        ) {
          setSelection(null);
          return;
        }
        // A triple-click can end at offset zero of the next message. Let Cite own
        // that selection even when its common ancestor spans two responses.
        const viewport = root.closest<HTMLElement>("[data-assistant-citation-viewport]");
        if (viewport && captureAssistantTextSelection(viewport, selected)) {
          setSelection(null);
          return;
        }
        const rect = range.getBoundingClientRect();
        if (!rect.height || !rect.width) {
          setSelection(null);
          return;
        }
        const position = resolveSelectionActionPosition({
          bounds: document.body.getBoundingClientRect(),
          selectionRect: rect,
          pointer,
          viewport: { width: window.innerWidth, height: window.innerHeight },
        });
        setSelection({ root, range: range.cloneRange(), position });
      },
    });
    document.addEventListener("selectionchange", actions.selectionChanged);
    return () => {
      document.removeEventListener("selectionchange", actions.selectionChanged);
      actions.dispose();
    };
  }, []);
  if (!selection) return null;
  return (
    <Button
      ref={ref}
      size="xs"
      variant="glass"
      className="fixed z-50"
      aria-label={gt`Read selection`}
      style={{
        left: Math.min(selection.position.x, window.innerWidth - 100),
        top: Math.min(selection.position.y, window.innerHeight - 40),
      }}
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => {
        readAlong(selection.root, selection.range);
        window.getSelection()?.removeAllRanges();
        setSelection(null);
      }}
    >
      <Volume2Icon />
      {gt`Read`}
    </Button>
  );
}

export function AlongHost() {
  // oxlint-disable-next-line orbicient/no-unreasoned-state-sync -- release audio, timers and native speech when leaving this document
  useEffect(() => {
    // Warm the asynchronous voice list before the first Read gesture.
    if (!window.desktopBridge?.along) window.speechSynthesis?.getVoices();
    window.addEventListener("pagehide", stopAlong);
    return () => {
      window.removeEventListener("pagehide", stopAlong);
      stopAlong();
    };
  }, []);
  return createPortal(
    <>
      <SelectionRead />
      <AlongPlayer />
    </>,
    document.body,
  );
}
