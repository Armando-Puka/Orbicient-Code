import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, fakeTimers, render } from "../../../test/render";
import { configureAlong, readAlong, skipAlong, stopAlong, toggleAlong } from "~/lib/along";
import { AlongControl, AlongHost, registerAlongDock } from "./Along";

function setup() {
  return {
    [Symbol.dispose]() {
      stopAlong();
      configureAlong({ focus: false, rate: 1, voice: "af_heart", follow: true });
      vi.unstubAllGlobals();
      window.getSelection()?.removeAllRanges();
    },
  };
}

const button = (name: string) => page.getByRole("button", { name, exact: true });
function highlighted(name: string) {
  return Array.from(CSS.highlights.get("along-" + name) ?? [], (range) => range.toString());
}

function stubAudio() {
  const clock = vi.fn(() => 0);
  class AudioStub {
    get currentTime() {
      return clock();
    }
    duration = 1;
    paused = true;
    onplaying?: () => void;
    play() {
      this.paused = false;
      this.onplaying?.();
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
  }
  vi.stubGlobal("Audio", AudioStub);
  return clock;
}

it("reads a selection across formatting, follows timed words and clears focus when stopped", async () => {
  using _reader = setup();
  const clock = stubAudio();
  const along = vi.fn(async () => ({
    audio: new Uint8Array([1]),
    words: [
      { text: "formatted", start: 0, end: 0.75 },
      { text: "text.", start: 0.75, end: 1 },
    ],
  }));
  vi.stubGlobal("desktopBridge", { along });
  await using screen = await render(
    <>
      <AlongHost />
      <AlongControl threadRef={null} />
      <div data-chat-column>
        <p>
          Before <strong>formatted</strong> text. Another sentence. After
        </p>
        <div ref={registerAlongDock} data-testid="composer" />
      </div>
    </>,
    { router: false },
  );
  const strong = screen.getByText("formatted").element();
  const range = document.createRange();
  range.setStartBefore(strong);
  range.setEnd(strong.nextSibling!, 24);
  window.getSelection()?.addRange(range);
  await userEvent.click(button("Read selection"));
  await expect.element(button("Pause")).toBeVisible();
  expect(along).toHaveBeenNthCalledWith(1, { voice: "af_heart", text: "formatted text." });
  expect(along).toHaveBeenNthCalledWith(2, { voice: "af_heart", text: "Another sentence." });
  expect(highlighted("sentence")).toEqual(["formatted text."]);
  expect(highlighted("word")).toEqual(["formatted"]);
  const composer = screen.getByTestId("composer");
  await expect.element(composer.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect.element(button("Previous sentence")).toBeDisabled();
  await userEvent.click(button("Follow along"));
  await expect.element(button("Follow along")).toHaveAttribute("aria-pressed", "false");
  const firstWord = CSS.highlights.get("along-word");
  await userEvent.click(button("Focus"));
  expect(CSS.highlights.get("along-word")).toBe(firstWord);
  await expect.element(button("Focus")).toHaveAttribute("aria-pressed", "true");
  expect(highlighted("focus")).toEqual(["Before ", " Another sentence. After"]);
  {
    using hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    clock.mockReturnValue(0.8);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(highlighted("word")).toEqual(["formatted"]);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(highlighted("word")).toEqual(["text."]);
  }
  await userEvent.click(button("Pause"));
  await expect.element(composer.getByText("Paused")).toBeVisible();
  await userEvent.click(composer.getByRole("combobox", { name: "Speed" }));
  await userEvent.click(page.getByRole("option", { name: "1.25×" }));
  await expect.element(composer.getByText("1.25×")).toBeVisible();
  await expect.element(button("Resume")).toBeVisible();
  expect(along).toHaveBeenCalledTimes(2);
  await userEvent.click(button("Along"));
  await expect.element(page.getByRole("switch", { name: "Focus" })).toBeChecked();
  await expect.element(page.getByRole("switch", { name: "Follow along" })).not.toBeChecked();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(composer.getByRole("button", { name: "Next sentence" }));
  expect(highlighted("sentence")).toEqual(["Another sentence."]);
  await expect.element(button("Next sentence")).toBeDisabled();
  await userEvent.click(button("Previous sentence"));
  expect(highlighted("sentence")).toEqual(["formatted text."]);
  await userEvent.click(composer.getByRole("combobox", { name: "Voice" }));
  await userEvent.click(page.getByRole("option", { name: "Sarah" }));
  await expect.element(button("Resume")).toBeVisible();
  expect(along).toHaveBeenCalledTimes(2);
  await userEvent.click(button("Resume"));
  expect(along).toHaveBeenNthCalledWith(3, { voice: "af_sarah", text: "formatted text." });
  await userEvent.click(button("Stop"));
  expect(highlighted("word")).toEqual([]);
  expect(highlighted("sentence")).toEqual([]);
  expect(highlighted("focus")).toEqual([]);
  await expect.element(composer.getByRole("group", { name: "Along" })).not.toBeInTheDocument();
  expect(strong.textContent).toBe("formatted");
});

it("does not poll the audio clock between words when a waveform is available", async () => {
  using _reader = setup();
  const clock = stubAudio();
  const audio = new Uint8Array(44 + 24000 * 2);
  const header = new DataView(audio.buffer);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, 24000, true);
  header.setUint16(34, 16, true);
  audio.set(new TextEncoder().encode("data"), 36);
  vi.stubGlobal("desktopBridge", {
    along: async () => ({
      audio,
      words: [
        { text: "Read", start: 0, end: 0.75 },
        { text: "this.", start: 0.75, end: 1 },
      ],
    }),
  });
  await using screen = await render(
    <>
      <AlongHost />
      <p>Read this.</p>
    </>,
    { router: false },
  );
  using _timers = fakeTimers();
  await act(() => readAlong(screen.getByText("Read this.").element() as HTMLElement));
  expect(highlighted("word")).toEqual(["Read"]);
  clock.mockClear();
  await act(() => vi.advanceTimersByTime(700));
  expect(clock).not.toHaveBeenCalled();
  clock.mockReturnValue(0.75);
  await act(() => vi.advanceTimersByTime(50));
  expect(highlighted("word")).toEqual(["this."]);
});

it("avoids extra speech generation when adjusting speed, skipping ahead and navigating while paused", async () => {
  using _reader = setup();
  stubAudio();
  const pending = Promise.withResolvers<{ audio: Uint8Array; words: [] }>();
  const along = vi.fn(() => pending.promise);
  vi.stubGlobal("desktopBridge", { along });
  await using screen = await render(
    <>
      <AlongHost />
      <p>One. Two. Three. Four.</p>
    </>,
    { router: false },
  );
  const paragraph = screen.getByText("One. Two. Three. Four.").element();
  await act(() => readAlong(paragraph as HTMLElement));
  await act(() => configureAlong({ rate: 1.25 }));
  expect(along).toHaveBeenCalledTimes(1);
  await act(async () => {
    pending.resolve({ audio: new Uint8Array([1]), words: [] });
    await pending.promise;
  });
  expect(along).toHaveBeenCalledTimes(2);
  await act(() => skipAlong(1));
  expect(highlighted("sentence")).toEqual(["Two."]);
  expect(along).toHaveBeenNthCalledWith(3, { text: "Three.", voice: "af_heart" });
  await act(() => toggleAlong());
  await act(() => skipAlong(1));
  await act(() => skipAlong(1));
  expect(highlighted("sentence")).toEqual(["Four."]);
  expect(along).toHaveBeenCalledTimes(3);
  await act(() => skipAlong(-1));
  await act(() => configureAlong({ voice: "af_sarah" }));
  await act(() => toggleAlong());
  expect(along).toHaveBeenNthCalledWith(4, { text: "Three.", voice: "af_sarah" });
  expect(along).toHaveBeenNthCalledWith(5, { text: "Four.", voice: "af_sarah" });
});

it("ignores a late voice response after stop", async () => {
  using _reader = setup();
  const pending = Promise.withResolvers<null>();
  vi.stubGlobal("desktopBridge", { along: () => pending.promise });
  await using screen = await render(
    <>
      <AlongHost />
      <p>Read this.</p>
    </>,
    { router: false },
  );
  await act(() => readAlong(screen.getByText("Read this.").element() as HTMLElement));
  await userEvent.click(button("Stop"));
  await act(async () => {
    pending.resolve(null);
    await pending.promise;
  });
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  expect(highlighted("sentence")).toEqual([]);
});

it("never sends a selection to a remote browser voice", async () => {
  using _reader = setup();
  const speak = vi.fn();
  vi.stubGlobal("speechSynthesis", {
    getVoices: () => [{ localService: false, default: true }],
    speak,
  });
  await using screen = await render(
    <>
      <AlongHost />
      <p>Private text.</p>
    </>,
    { router: false },
  );
  await act(() => readAlong(screen.getByText("Private text.").element() as HTMLElement));
  await expect.element(page.getByRole("alert")).toBeVisible();
  expect(speak).not.toHaveBeenCalled();
  await userEvent.click(button("Close"));
});

it("reads only the selected part of a text node and stops on navigation", async () => {
  using _reader = setup();
  const pending = Promise.withResolvers<null>();
  const along = vi.fn(() => pending.promise);
  vi.stubGlobal("desktopBridge", { along });
  await using screen = await render(
    <>
      <AlongHost />
      <p>Before. Read this. After.</p>
    </>,
    { router: false },
  );
  const paragraph = screen.getByText("Before. Read this. After.").element();
  const text = paragraph.firstChild!;
  window.getSelection()?.setBaseAndExtent(text, 18, text, 8);
  await userEvent.click(button("Read selection"));
  expect(along).toHaveBeenCalledExactlyOnceWith({ voice: "af_heart", text: "Read this." });
  expect(highlighted("sentence")).toEqual(["Read this."]);
  await screen.rerender(<AlongHost />);
  await expect.element(button("Stop")).not.toBeInTheDocument();
  expect(highlighted("sentence")).toEqual([]);
  pending.resolve(null);
});
