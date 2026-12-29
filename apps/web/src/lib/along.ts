import { ALONG_VOICES, type AlongAudio, type AlongRequest } from "@t3tools/contracts/along";
import * as Schema from "effect/Schema";
import { useSyncExternalStore } from "react";
import { readLocalStorageValue, writeLocalStorageValue } from "../hooks/useLocalStorage";
import { alongSource } from "./assistantTextSelection";

const preferences = Schema.Struct({
  voice: Schema.String,
  rate: Schema.Number.check(Schema.isBetween({ minimum: 0.5, maximum: 3 })),
  focus: Schema.Boolean,
  follow: Schema.Boolean,
});
const defaults = { voice: "af_heart", rate: 1, focus: false, follow: true };
type Preferences = typeof preferences.Type;
type Source = NonNullable<ReturnType<typeof alongSource>>;
export type AlongTrack = NonNullable<ReturnType<typeof waveformTrack>>;
type Playback = {
  root: HTMLElement;
  track?: AlongTrack;
  sentence: number;
  count: number;
  paused: boolean;
  status: "loading" | "playing" | "failed";
};
let state: { settings: Preferences; playback: Playback | null } = {
  settings: readLocalStorageValue("orbicient:along", defaults, preferences),
  playback: null,
};
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function useAlong() {
  return useSyncExternalStore(subscribe, () => state);
}
function publish(playback: Playback | null, settings = state.settings) {
  state = { playback, settings };
  for (const fn of listeners) fn();
}

type Span = { start: number; end: number };
function split(text: string) {
  const sentences: Span[] = [];
  const pieces: (Span & { sentence: number })[] = [];
  for (const { segment, index } of new Intl.Segmenter(undefined, {
    granularity: "sentence",
  }).segment(text)) {
    let start = index + segment.length - segment.trimStart().length;
    const end = index + segment.trimEnd().length;
    if (start >= end) continue;
    const sentence = sentences.push({ start, end }) - 1;
    while (start < end) {
      let limit = Math.min(end, start + 460);
      if (limit < end) {
        const space = text.lastIndexOf(" ", limit);
        if (space > start) limit = space;
        else if (/[\uD800-\uDBFF]/u.test(text.charAt(limit - 1))) limit--;
      }
      pieces.push({ sentence, start, end: limit });
      start = limit;
      while (start < end && /\s/u.test(text.charAt(start))) start++;
    }
  }
  return { sentences, pieces };
}

const HIGHLIGHTS = ["along-word", "along-sentence", "along-focus"];
function paint(name: string, ranges: Range[], priority = 0) {
  if (!globalThis.CSS?.highlights) return;
  if (ranges.length) {
    const highlight = new Highlight(...ranges);
    highlight.priority = priority;
    CSS.highlights.set(name, highlight);
  } else CSS.highlights.delete(name);
  // index.css scopes Along's highlight rules to this marker, set only while one paints.
  document.documentElement.toggleAttribute(
    "data-along-highlights",
    HIGHLIGHTS.some((highlight) => CSS.highlights.has(highlight)),
  );
}
function reveal(range: Range) {
  const rect = range.getBoundingClientRect();
  for (let node = range.startContainer.parentElement; node; node = node.parentElement) {
    if (
      node.scrollHeight <= node.clientHeight ||
      !/auto|scroll/u.test(getComputedStyle(node).overflowY)
    )
      continue;
    const bounds = node.getBoundingClientRect();
    if (rect.top < bounds.top || rect.bottom > bounds.bottom) {
      node.scrollTop += rect.top - bounds.top - node.clientHeight * 0.25;
    }
    break;
  }
}
function highlightSentence(source: Source, sentence: Span) {
  const range = source.range(sentence.start, sentence.end);
  if (!range) return false;
  paint("along-sentence", [range], 1);
  const dim: Range[] = [];
  if (state.settings.focus) {
    const before = document.createRange();
    before.selectNodeContents(source.root);
    const after = before.cloneRange();
    before.setEnd(range.startContainer, range.startOffset);
    after.setStart(range.endContainer, range.endOffset);
    dim.push(before, after);
  }
  paint("along-focus", dim);
  if (state.settings.follow) reveal(range);
  return true;
}

export function localVoices() {
  return window.speechSynthesis?.getVoices().filter((voice) => voice.localService) ?? [];
}
function isKokoro(voice: string): voice is AlongRequest["voice"] {
  return Object.hasOwn(ALONG_VOICES, voice);
}

function wordOffsets(text: string, words: AlongAudio["words"], duration: number) {
  let offset = 0;
  const timed = words.flatMap((word) => {
    const start = text.indexOf(word.text, offset);
    if (start < 0 || !word.text) return [];
    offset = start + word.text.length;
    return [{ start, end: offset, time: word.start }];
  });
  if (timed.length) return timed;
  return Array.from(text.matchAll(/\S+/gu), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
    time: (duration * match.index) / text.length,
  }));
}

// Only the desktop reader supplies mono 16-bit PCM. Browser voices report word boundaries.
function waveformSamples(bytes: Uint8Array) {
  if (bytes.byteLength < 44 || bytes.byteOffset % 2) return;
  const header = new DataView(bytes.buffer, bytes.byteOffset, 44);
  if (
    header.getUint32(36) !== 0x64617461 ||
    header.getUint16(20, true) !== 1 ||
    header.getUint16(22, true) !== 1 ||
    header.getUint16(34, true) !== 16
  )
    return;
  return {
    samples: new Int16Array(
      bytes.buffer,
      bytes.byteOffset + 44,
      Math.floor((bytes.byteLength - 44) / 2),
    ),
    sampleRate: header.getUint32(24, true),
  };
}

function waveformTrack(bytes?: Uint8Array) {
  let draw: ((time: number) => void) | undefined;
  let latest = 0;
  return {
    pcm: bytes && waveformSamples(bytes),
    subscribe(listener: (time: number) => void) {
      draw = listener;
      listener(latest);
      return () => {
        draw = undefined;
      };
    },
    update(time: number) {
      latest = time;
      draw?.(time);
    },
  };
}

function createReader(source: Source) {
  const { sentences, pieces } = split(source.text);
  let index = 0;
  let generation = 0;
  let cleanup = () => {};
  let toggle = () => {};
  let adjustRate: (() => void) | null = null;
  let preload: { index: number; voice: string; audio: Promise<AlongAudio | null> } | undefined;
  const observer = new MutationObserver(() => {
    if (!source.root.isConnected) stopAlong();
  });
  for (let node = source.root.parentElement; node; node = node.parentElement)
    observer.observe(node, { childList: true });
  function clear() {
    generation++;
    cleanup();
    cleanup = () => {};
    adjustRate = null;
    toggle = () => {};
    paint("along-word", []);
  }
  function dispose() {
    clear();
    observer.disconnect();
    paint("along-focus", []);
    paint("along-sentence", []);
  }
  function start(next: number, paused = false) {
    clear();
    const id = generation;
    const piece = pieces[next];
    const sentence = piece && sentences[piece.sentence];
    if (!piece || !sentence || !source.root.isConnected || !highlightSentence(source, sentence)) {
      stopAlong();
      return;
    }
    index = next;
    const text = source.text.slice(piece.start, piece.end);
    const playback = {
      root: source.root,
      sentence: piece.sentence,
      count: sentences.length,
      paused,
      status: "loading",
    } as const;
    publish(playback);
    if (paused) {
      toggle = () => start(next);
      return;
    }
    const { voice, rate } = state.settings;
    const prepared = preload?.index === next && preload.voice === voice ? preload.audio : undefined;
    preload = undefined;
    const fail = () => {
      if (id !== generation) return;
      stopAlong();
      publish({ ...playback, status: "failed" });
    };
    const ready = (track: AlongTrack) => {
      if (id === generation && state.playback)
        publish({ ...state.playback, status: "playing", track });
    };
    const finish = () => {
      if (id === generation) start(index + 1);
    };
    const mark = (start: number, end: number) => {
      if (id !== generation) return;
      const range = source.range(piece.start + start, Math.min(piece.end, piece.start + end));
      if (!range) {
        stopAlong();
        return;
      }
      paint("along-word", [range], 2);
    };
    const speak = window.desktopBridge?.along;
    if (!speak || !isKokoro(voice)) {
      const available = localVoices();
      const local =
        available.find((item) => item.voiceURI === voice) ??
        available.find((item) => item.default) ??
        available[0];
      if (!local) {
        fail();
        return;
      }
      const speech = window.speechSynthesis;
      const utterance = new SpeechSynthesisUtterance(text);
      const track = waveformTrack();
      utterance.voice = local;
      utterance.lang = local.lang;
      utterance.rate = rate;
      utterance.onboundary = (event) => {
        if (event.name === "sentence" || id !== generation || state.playback?.paused) return;
        track.update(event.elapsedTime);
        const length = event.charLength || text.slice(event.charIndex).match(/^\S+/u)?.[0].length;
        if (length) mark(event.charIndex, event.charIndex + length);
      };
      utterance.onend = finish;
      utterance.onerror = fail;
      let started = false;
      toggle = () => {
        if (state.playback?.paused) speech.pause();
        else if (started) speech.resume();
        else {
          started = true;
          speech.resume();
          speech.speak(utterance);
        }
      };
      cleanup = () => {
        if (started) speech.cancel();
      };
      ready(track);
      toggle();
      return;
    }
    const render = (input: string) => speak({ text: input, voice }).catch(() => null);
    void (prepared ?? render(text))
      .then((audio) => {
        if (id !== generation) return;
        if (!audio) {
          fail();
          return;
        }
        if (!audio.audio.length) {
          start(index + 1, state.playback?.paused);
          return;
        }
        const url = URL.createObjectURL(
          new Blob([new Uint8Array(audio.audio)], { type: "audio/wav" }),
        );
        const player = new Audio(url);
        const track = waveformTrack(audio.audio);
        let timer: number | undefined;
        let words: ReturnType<typeof wordOffsets> | undefined;
        let marked = -1;
        const sync = () => {
          window.clearTimeout(timer);
          if (
            id !== generation ||
            player.paused ||
            document.hidden ||
            !Number.isFinite(player.duration)
          )
            return;
          words ??= wordOffsets(text, audio.words, player.duration);
          const time = player.currentTime;
          const current = words.findLastIndex((w) => w.time <= time);
          const word = words[current];
          if (word && current !== marked) {
            marked = current;
            mark(word.start, word.end);
            track.update(time);
          }
          const upcoming = words[current + 1];
          if (upcoming && id === generation)
            timer = window.setTimeout(
              sync,
              Math.max(10, ((upcoming.time - time) * 1000) / player.playbackRate),
            );
        };
        adjustRate = () => {
          player.playbackRate = state.settings.rate;
          sync();
        };
        player.onplaying = () => {
          sync();
          if (id !== generation || player.paused || preload) return;
          const following = pieces[index + 1];
          if (following) {
            preload = {
              index: index + 1,
              voice,
              audio: render(source.text.slice(following.start, following.end)),
            };
          }
        };
        player.onended = finish;
        player.onerror = fail;
        document.addEventListener("visibilitychange", sync);
        cleanup = () => {
          document.removeEventListener("visibilitychange", sync);
          window.clearTimeout(timer);
          player.pause();
          URL.revokeObjectURL(url);
        };
        toggle = () => {
          if (state.playback?.paused) {
            window.clearTimeout(timer);
            player.pause();
          } else
            void player.play().catch(() => {
              if (!state.playback?.paused) fail();
            });
        };
        adjustRate();
        ready(track);
        toggle();
      })
      .catch(fail);
  }
  return {
    start,
    dispose,
    toggle: () => toggle(),
    skip: (direction: number) => {
      const current = state.playback;
      if (!current) return;
      const next = pieces.findIndex((piece) => piece.sentence === current.sentence + direction);
      if (next >= 0) start(next, current.paused);
    },
    configure: (previous: Preferences) => {
      const current = state.playback;
      if (!current || current.status === "failed") return;
      if (
        previous.voice !== state.settings.voice ||
        (previous.rate !== state.settings.rate && current.status === "playing" && !adjustRate)
      ) {
        start(index, current.paused);
        return;
      }
      const span = sentences[current.sentence];
      if (span) highlightSentence(source, span);
      adjustRate?.();
    },
  };
}

let reader: ReturnType<typeof createReader> | undefined;
export function configureAlong(changes: Partial<Preferences>) {
  const previous = state.settings;
  const settings = { ...previous, ...changes };
  writeLocalStorageValue("orbicient:along", settings, defaults, preferences);
  publish(state.playback, settings);
  reader?.configure(previous);
}
export function stopAlong() {
  reader?.dispose();
  reader = undefined;
  publish(null);
}
export function toggleAlong() {
  if (!state.playback) return;
  publish({ ...state.playback, paused: !state.playback.paused });
  reader?.toggle();
}
export function skipAlong(direction: -1 | 1) {
  reader?.skip(direction);
}
export function readAlong(root: HTMLElement, range?: Range) {
  const source = alongSource(root, range);
  if (!source) return;
  stopAlong();
  reader = createReader(source);
  reader.start(0);
}
