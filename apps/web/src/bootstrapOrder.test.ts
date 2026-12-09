import { expect, it, vi } from "vite-plus/test";

const order = vi.hoisted((): Array<string> => []);

vi.mock("./indexedDbCarryOver", () => ({
  INDEXED_DB_MOVES: [],
  moveIndexedDbDatabases: async () => {
    await Promise.resolve();
    order.push("move");
  },
}));

vi.mock("./main", () => {
  order.push("main");
  return { startup: undefined };
});

it("moves IndexedDB databases before loading the app", async () => {
  vi.stubGlobal("window", Object.assign(new EventTarget(), { location: {} }));
  try {
    const { boot } = await import("./bootstrap");
    await boot;
    expect(order).toEqual(["move", "main"]);
  } finally {
    vi.unstubAllGlobals();
  }
});
