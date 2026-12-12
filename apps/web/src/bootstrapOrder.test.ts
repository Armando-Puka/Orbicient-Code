import { beforeEach, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  order: [] as Array<string>,
  handover: "nothing" as "skipped" | "nothing" | "reloading" | "failed",
}));

vi.mock("./desktopHandover", () => ({
  runDesktopHandover: async () => {
    await Promise.resolve();
    state.order.push("handover");
    return state.handover;
  },
}));

vi.mock("./indexedDbCarryOver", () => ({
  INDEXED_DB_MOVES: [],
  moveIndexedDbDatabases: async () => {
    await Promise.resolve();
    state.order.push("move");
  },
}));

vi.mock("./main", () => {
  state.order.push("main");
  return { startup: undefined };
});

beforeEach(() => {
  state.order.length = 0;
  vi.resetModules();
  vi.stubGlobal("window", Object.assign(new EventTarget(), { location: {} }));
  return () => vi.unstubAllGlobals();
});

it("hands storage over, then moves IndexedDB databases, then loads the app", async () => {
  state.handover = "nothing";
  const { boot } = await import("./bootstrap");
  await boot;
  expect(state.order).toEqual(["handover", "move", "main"]);
});

it("loads nothing more after the hand-over reloads the page", async () => {
  state.handover = "reloading";
  const { boot } = await import("./bootstrap");
  let settled = false;
  void boot.then(() => (settled = true));
  await vi.dynamicImportSettled();
  expect(state.order).toEqual(["handover"]);
  expect(settled).toBe(false);
});
