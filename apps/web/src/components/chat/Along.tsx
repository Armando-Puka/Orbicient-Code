import { ALONG_VOICES } from "@t3tools/contracts/along";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import {
  AudioLinesIcon,
  FocusIcon,
  ListEndIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  SquareIcon,
  Volume2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { observeIntersection } from "~/lib/observeIntersection";
import {
  type AlongTrack,
  configureAlong,
  localVoices,
  readAlong,
  skipAlong,
  stopAlong,
  toggleAlong,
  useAlong,
} from "~/lib/along";
import { observeSelectionActions, type SelectionPoint } from "~/lib/selectionActions";
import { captureAssistantTextSelection } from "~/lib/assistantTextSelection";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Select, SelectTrigger, SelectItem, SelectPopup, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { ComposerBanner } from "./ComposerBanner";

const READER_NAME = "Along";
const rates = [0.75, 1, 1.25, 1.5, 1.75, 2].map((rate) => ({
  value: String(rate),
  label: rate + "×",
}));

function Choice({
  label,
  value,
  items,
  onChange,
  inline,
}: {
  label: string;
  value: string;
  items: { label: string; value: string }[];
  onChange: (value: string) => void;
  inline: boolean;
}) {
  return (
    <span className="flex min-w-0 items-center justify-between gap-2">
      {!inline && label}
      <Select
        items={items}
        value={value}
        onValueChange={(next) => {
          if (next) onChange(next);
        }}
      >
        <SelectTrigger
          variant="ghost"
          size="compact"
          aria-label={label}
          className={inline ? "max-w-24 @min-[30rem]:max-w-36" : "max-w-36"}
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
    </span>
  );
}

function useVoiceChoices() {
  const desktop = Boolean(window.desktopBridge?.along);
  const [voices, setVoices] = useState(() => (desktop ? [] : localVoices()));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- browsers publish installed voices asynchronously
  useEffect(() => {
    if (desktop) return;
    const refresh = () => setVoices(localVoices());
    window.speechSynthesis?.addEventListener("voiceschanged", refresh);
    return () => window.speechSynthesis?.removeEventListener("voiceschanged", refresh);
  }, [desktop]);
  const choices = desktop
    ? Object.entries(ALONG_VOICES).map(([value, label]) => ({ value, label }))
    : voices.map((voice) => ({ value: voice.voiceURI, label: voice.name }));
  return { choices, defaultVoice: voices.find((voice) => voice.default)?.voiceURI };
}

function AlongSettings(
  props: { inline: true } | { inline?: false; reply: HTMLElement | null; onRead: () => void },
) {
  const inline = props.inline ?? false;
  const gt = useGT();
  const { settings } = useAlong();
  const { choices, defaultVoice } = useVoiceChoices();
  const voice =
    choices.find((item) => item.value === settings.voice) ??
    choices.find((item) => item.value === defaultVoice) ??
    choices[0];
  const controls = (
    <>
      {voice ? (
        <Choice
          inline={inline}
          label={gt`Voice`}
          value={voice.value}
          items={choices}
          onChange={(value) => configureAlong({ voice: value })}
        />
      ) : (
        <span className="text-xs text-muted-foreground">{gt`No local voice available`}</span>
      )}
      <Choice
        inline={inline}
        label={gt`Speed`}
        value={String(settings.rate)}
        items={rates}
        onChange={(value) => configureAlong({ rate: Number(value) })}
      />
    </>
  );
  if (props.inline) return controls;
  const { reply, onRead } = props;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="flex items-center gap-2 font-medium">
        <AudioLinesIcon className="size-4 text-warning-foreground" />
        {READER_NAME}
      </div>
      <div className="flex flex-col gap-1">{controls}</div>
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
      <SentenceControls />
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
  const ownerDocument = useOwnerWindow().document;
  const [open, setOpen] = useState(false);
  const [reply, setReply] = useState<HTMLElement | null>(null);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next)
          setReply(
            [
              ...ownerDocument.querySelectorAll<HTMLElement>("[data-assistant-citation-source]"),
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
      <SharedTooltipTrigger
        render={<span className="flex shrink-0 [-webkit-app-region:no-drag]" />}
        label={READER_NAME}
        side="bottom"
        disabled={open}
      >
        <PopoverTrigger render={<Button variant="ghost" size="icon-sm" aria-label={READER_NAME} />}>
          <AudioLinesIcon className="size-4" />
        </PopoverTrigger>
      </SharedTooltipTrigger>
      <PopoverPopup align="end" width="sm">
        <AlongSettings reply={reply} onRead={() => setOpen(false)} />
      </PopoverPopup>
    </Popover>
  );
}

const docks = new Map<Element, HTMLElement>();
const dockListeners = new Set<() => void>();
export function registerAlongDock(element: HTMLDivElement | null) {
  const column = element?.closest("[data-chat-column]");
  if (!element || !column) return;
  docks.set(column, element);
  for (const listener of dockListeners) listener();
  return () => {
    if (docks.get(column) !== element) return;
    docks.delete(column);
    for (const listener of dockListeners) listener();
  };
}

function subscribeDock(listener: () => void) {
  dockListeners.add(listener);
  return () => {
    dockListeners.delete(listener);
  };
}

function waveformPath(track?: AlongTrack, time = 0) {
  const pcm = track?.pcm;
  const end = pcm ? Math.floor(time * pcm.sampleRate) + 6 * 1024 : 0;
  let path = "";
  for (let bar = 0; bar < 12; bar++) {
    const start = end - (12 - bar) * 1024;
    let energy = 0;
    if (pcm) {
      const limit = Math.min(start + 1024, pcm.samples.length);
      for (let i = Math.max(0, start); i < limit; i += 4) energy += (pcm.samples[i] ?? 0) ** 2;
    }
    const height =
      track && !pcm
        ? 2 + Math.round(4 * Math.abs(Math.sin(bar * 1.2 + time * 3)))
        : Math.max(1, Math.min(7, Math.round(Math.sqrt(energy / 256) / 680)));
    path += `M${bar * 4 + 2} ${8 - height}v${height * 2}`;
  }
  return path;
}

const silentWaveform = waveformPath();

function AlongWaveform({ track }: { track: AlongTrack | undefined }) {
  const path = useRef<SVGPathElement>(null);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Each spoken word starts a short 15 fps pulse without polling the audio clock.
  useEffect(() => {
    const element = path.current;
    const meter = element?.ownerSVGElement;
    if (!element || !meter || !track || reducedMotion) return;
    let pulse: Animation | undefined;
    const draw = (time: number) => {
      if (document.hidden) return;
      const next = waveformPath(track, time);
      if (next !== element.getAttribute("d")) element.setAttribute("d", next);
      pulse?.cancel();
      pulse = meter.animate(
        [{ transform: "scaleY(.55)" }, { transform: "scaleY(1)" }, { transform: "scaleY(.55)" }],
        { duration: 400, easing: "steps(6)", fill: "forwards" },
      );
    };
    let unsubscribe: (() => void) | undefined;
    const disconnect = observeIntersection(meter, (entry) => {
      unsubscribe?.();
      pulse?.cancel();
      unsubscribe = entry.isIntersecting ? track.subscribe(draw) : undefined;
    });
    return () => {
      disconnect();
      unsubscribe?.();
      pulse?.cancel();
      element.setAttribute("d", silentWaveform);
    };
  }, [track, reducedMotion]);
  return (
    <svg
      aria-hidden
      viewBox="0 0 48 16"
      className="h-4 w-12 shrink-0 stroke-(--along-accent)"
      strokeWidth="2"
      strokeLinecap="round"
    >
      <path ref={path} d={silentWaveform} />
    </svg>
  );
}

function PlayerButton({
  label,
  onClick,
  pressed,
  disabled,
  showLabel,
  children,
}: {
  label: string;
  onClick: () => void;
  pressed?: boolean;
  disabled?: boolean;
  showLabel?: boolean;
  children: React.ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button
          variant={pressed ? "ghost-warning" : "ghost"}
          size={showLabel ? "xs" : "icon-xs"}
          aria-label={label}
          aria-pressed={pressed}
          data-pressed={pressed || undefined}
          disabled={disabled}
          onClick={onClick}
        />
      }
    >
      {children}
      {showLabel && <span className="hidden max-w-28 truncate @min-[38rem]:inline">{label}</span>}
    </SharedTooltipTrigger>
  );
}

function SentenceControls({ inline = false }: { inline?: boolean }) {
  const gt = useGT();
  const { playback } = useAlong();
  if (!playback || playback.status === "failed") return null;
  const previousLabel = gt`Previous sentence`;
  const nextLabel = gt`Next sentence`;
  const count = (
    <span className="shrink-0 px-1 text-xs text-muted-foreground tabular-nums">
      {playback.sentence + 1} / {playback.count}
    </span>
  );
  return (
    <span className="flex shrink-0 items-center justify-center gap-0.5">
      <PlayerButton
        label={previousLabel}
        disabled={playback.sentence === 0}
        onClick={() => skipAlong(-1)}
      >
        <SkipBackIcon />
      </PlayerButton>
      {inline ? (
        <PlayerButton label={playback.paused ? gt`Resume` : gt`Pause`} onClick={toggleAlong}>
          {playback.paused ? (
            <PlayIcon className="fill-current" />
          ) : (
            <PauseIcon className="fill-current" />
          )}
        </PlayerButton>
      ) : (
        count
      )}
      <PlayerButton
        label={nextLabel}
        disabled={playback.sentence + 1 >= playback.count}
        onClick={() => skipAlong(1)}
      >
        <SkipForwardIcon />
      </PlayerButton>
      {inline ? count : null}
    </span>
  );
}

function AlongPlayer() {
  const gt = useGT();
  const { playback, settings } = useAlong();
  const dock = useSyncExternalStore(subscribeDock, () => {
    const column = playback?.root.closest("[data-chat-column]");
    return column && docks.get(column);
  });
  if (!playback) return null;
  const failed = playback.status === "failed";
  const player = (
    <ComposerBanner.Root
      role="group"
      aria-label={READER_NAME}
      detached={!dock}
      className="[--chat-composer-attached-tint:color-mix(in_srgb,var(--along-accent)_9%,transparent)] [--chat-composer-attached-outline:color-mix(in_srgb,var(--along-accent)_32%,transparent)]"
    >
      <ComposerBanner.Row layout="wrap-actions" className="gap-y-1">
        <ComposerBanner.Content className="gap-2">
          {failed ? (
            <span role="alert">{gt`Could not play the local voice`}</span>
          ) : (
            <>
              <SentenceControls inline />
              <AlongWaveform track={playback.paused ? undefined : playback.track} />
              <span className="truncate font-medium @min-[25rem]:@max-[35rem]:sr-only">
                {playback.paused
                  ? gt`Paused`
                  : playback.status === "loading"
                    ? gt`Loading…`
                    : gt`Reading aloud`}
              </span>
            </>
          )}
        </ComposerBanner.Content>
        <ComposerBanner.Actions className="min-w-0">
          {!failed ? (
            <>
              <AlongSettings inline />
              <PlayerButton
                label={gt`Focus`}
                pressed={settings.focus}
                onClick={() => configureAlong({ focus: !settings.focus })}
              >
                <FocusIcon />
              </PlayerButton>
              <PlayerButton
                label={gt`Follow along`}
                showLabel
                pressed={settings.follow}
                onClick={() => configureAlong({ follow: !settings.follow })}
              >
                <ListEndIcon />
              </PlayerButton>
            </>
          ) : null}
          <PlayerButton label={failed ? gt`Close` : gt`Stop`} onClick={stopAlong}>
            {failed ? <XIcon /> : <SquareIcon className="fill-current" />}
          </PlayerButton>
        </ComposerBanner.Actions>
      </ComposerBanner.Row>
    </ComposerBanner.Root>
  );
  return dock ? (
    createPortal(<ComposerBanner.Attachment>{player}</ComposerBanner.Attachment>, dock)
  ) : (
    <div className="fixed top-12 right-3 z-50 w-100 max-w-[calc(100vw-1.5rem)]">{player}</div>
  );
}

function selectionReadPosition(options: {
  bounds: { left: number; top: number; width: number; height: number };
  selectionRect: { right: number; bottom: number };
  pointer: SelectionPoint | null;
  viewport: { width: number; height: number };
}): SelectionPoint {
  const { bounds, selectionRect, pointer, viewport } = options;
  const preferred = pointer ?? { x: selectionRect.right, y: selectionRect.bottom + 4 };
  return {
    x: Math.max(
      8,
      Math.min(Math.max(bounds.left, preferred.x), bounds.left + bounds.width, viewport.width - 8),
    ),
    y: Math.max(
      8,
      Math.min(Math.max(bounds.top, preferred.y), bounds.top + bounds.height, viewport.height - 8),
    ),
  };
}

function SelectionRead() {
  const gt = useGT();
  const ref = useRef<HTMLButtonElement>(null);
  const [selection, setSelection] = useState<{
    root: HTMLElement;
    range: Range;
    position: SelectionPoint;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks native selections outside the assistant citation toolbar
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
        const position = selectionReadPosition({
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release audio, timers and native speech when leaving this document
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
