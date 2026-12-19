import { carryBackOrbicientStorage } from "@t3tools/client-runtime/orbicient-storage-carry-back";
import { describe, expect, it } from "vite-plus/test";

import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "./appearanceFonts";
import { PROMPT_STASH_STORAGE_KEY } from "./promptStashStore";
import { CUSTOM_THEMES_STORAGE_KEY, THEME_HALVES_STORAGE_KEY } from "./themePalette";

function createStorageStub(initial: Record<string, string> = {}): Storage {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
}

// Names the app reads today, as the first Orbicient fork stored them.
const READ_BY_THE_APP = [
  TYPOGRAPHY_ADVANCED_STORAGE_KEY,
  PROMPT_STASH_STORAGE_KEY,
  CUSTOM_THEMES_STORAGE_KEY,
  THEME_HALVES_STORAGE_KEY,
];
const asFirstFork = (key: string) => key.replace(/^t3code([:.])/, "orbicient$1");

describe("Orbicient storage carry-back", () => {
  it("stored orbicient keys are read by the new base", async () => {
    const localStorage = createStorageStub(
      Object.fromEntries(READ_BY_THE_APP.map((key) => [asFirstFork(key), `value of ${key}`])),
    );
    await carryBackOrbicientStorage({ localStorage });
    for (const key of READ_BY_THE_APP) {
      expect(key).toMatch(/^t3code[:.]/);
      expect(localStorage.getItem(key)).toBe(`value of ${key}`);
      expect(localStorage.getItem(asFirstFork(key))).toBe(`value of ${key}`);
    }
  });
});
