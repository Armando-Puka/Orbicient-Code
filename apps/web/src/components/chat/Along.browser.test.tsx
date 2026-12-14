import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { configureAlong, readAlong, stopAlong } from "~/lib/along";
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

it("reads a selection across formatting, follows timed words and clears focus when stopped", async () => {
  using _reader = setup();
  const along = vi.fn(async () => ({
    audio: new Uint8Array([1]),
    words: [
      { text: "formatted", start: 0, end: 0.75 },
      { text: "text.", start: 0.75, end: 1 },
    ],
  }));
  vi.stubGlobal("desktopBridge", { along });
  class AudioStub {
    currentTime = 0;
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
  await userEvent.click(button("Focus"));
  await expect.element(button("Focus")).toHaveAttribute("aria-pressed", "true");
  expect(highlighted("focus")).toEqual(["Before ", " Another sentence. After"]);
  await userEvent.click(button("Pause"));
  await expect.element(composer.getByText("Paused")).toBeVisible();
  await userEvent.click(composer.getByRole("combobox", { name: "Speed" }));
  await userEvent.click(page.getByRole("option", { name: "1.25×" }));
  await expect.element(composer.getByText("1.25×")).toBeVisible();
  await expect.element(button("Resume")).toBeVisible();
  expect(along).toHaveBeenCalledTimes(2);
  await userEvent.click(button("Along"));
  await expect.element(page.getByRole("switch", { name: "Focus" })).toBeChecked();
  await userEvent.click(button("Next sentence"));
  await userEvent.keyboard("{Escape}");
  expect(highlighted("sentence")).toEqual(["Another sentence."]);
  await userEvent.click(button("Resume"));
  await userEvent.click(button("Stop"));
  expect(highlighted("word")).toEqual([]);
  expect(highlighted("sentence")).toEqual([]);
  expect(highlighted("focus")).toEqual([]);
  await expect.element(composer.getByRole("group", { name: "Along" })).not.toBeInTheDocument();
  expect(strong.textContent).toBe("formatted");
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
