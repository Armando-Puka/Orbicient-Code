import { describe, expect, it } from "vite-plus/test";

import {
  ORBICIENT_CARRY_BACK_MARKER,
  carryBackOrbicientStorage,
  t3StorageName,
} from "./orbicientStorageCarryBack.ts";

function createStorageStub(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  const storage: Storage = {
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
  return { storage, entries: () => Object.fromEntries(store) };
}

describe("t3StorageName", () => {
  it("gives each first-fork name the T3 name it came from", () => {
    expect(t3StorageName("orbicient:theme")).toBe("t3code:theme");
    expect(t3StorageName("orbicient:github-routing:env-1")).toBe("t3code:github-routing:env-1");
    expect(t3StorageName("orbicient.diffHideTestFiles")).toBe("t3code.diffHideTestFiles");
    expect(t3StorageName("orbicient.side-chat-unconfirmed-fork.env.thread")).toBe(
      "t3code.side-chat-unconfirmed-fork.env.thread",
    );
    expect(t3StorageName("orbicient.issues.preferences")).toBe("t3.issues.preferences");
    expect(t3StorageName("orbicient.pullRequests.savedViews")).toBe("t3.pullRequests.savedViews");
    expect(t3StorageName("orbicient.backgroundActivity.clientId")).toBe(
      "t3.backgroundActivity.clientId",
    );
    expect(t3StorageName("orbicient:chatgpt-sharing-welcome:v1")).toBe(
      "t3:chatgpt-sharing-welcome:v1",
    );
  });

  it("leaves other keys and the caches that name keys inside them", () => {
    expect(t3StorageName("t3code:theme")).toBeUndefined();
    expect(t3StorageName("chat_thread_sidebar_open")).toBeUndefined();
    expect(t3StorageName("orbicient.pullRequests.recentDetails")).toBeUndefined();
    expect(t3StorageName("orbicient.pullRequests.detail:{}")).toBeUndefined();
    expect(t3StorageName("orbicient.pullRequests.listScope:{}")).toBeUndefined();
  });
});

describe("carryBackOrbicientStorage", () => {
  it("copies only where T3's name is empty, keeps the Orbicient copy, and repeats safely", async () => {
    const local = createStorageStub({
      "orbicient:theme": "dark",
      "orbicient:composer-drafts:v1": "old drafts",
      "t3code:composer-drafts:v1": "newer drafts",
    });
    const session = createStorageStub({ "orbicient:dismissed-app-modal-entries": "[1]" });
    const scope = { localStorage: local.storage, sessionStorage: session.storage };
    await carryBackOrbicientStorage(scope);
    await carryBackOrbicientStorage(scope);
    expect(local.entries()).toEqual({
      "orbicient:theme": "dark",
      "orbicient:composer-drafts:v1": "old drafts",
      "t3code:composer-drafts:v1": "newer drafts",
      "t3code:theme": "dark",
      [ORBICIENT_CARRY_BACK_MARKER]: "done",
    });
    expect(session.entries()).toEqual({
      "orbicient:dismissed-app-modal-entries": "[1]",
      "t3code:dismissed-app-modal-entries": "[1]",
    });
  });

  it("a value deleted after the carry-back stays deleted on the next start", async () => {
    const local = createStorageStub({
      "orbicient:composer-drafts:v1": "draft",
      "orbicient:dismissed-notices": "[1]",
    });
    const session = createStorageStub({ "orbicient:dismissed-app-modal-entries": "[1]" });
    const scope = { localStorage: local.storage, sessionStorage: session.storage };
    await carryBackOrbicientStorage(scope);
    local.storage.removeItem("t3code:composer-drafts:v1");
    session.storage.removeItem("t3code:dismissed-app-modal-entries");
    await carryBackOrbicientStorage(scope);
    expect(local.storage.getItem("t3code:composer-drafts:v1")).toBeNull();
    expect(local.storage.getItem("t3code:dismissed-notices")).toBe("[1]");
    expect(session.storage.getItem("t3code:dismissed-app-modal-entries")).toBeNull();
    expect(local.storage.getItem("orbicient:composer-drafts:v1")).toBe("draft");
  });

  it("a copy that fails is retried on the next start", async () => {
    const local = createStorageStub({ "orbicient:composer-drafts:v1": "draft" });
    let quotaExceeded = true;
    const flaky: Storage = {
      ...local.storage,
      key: (index) => local.storage.key(index),
      get length() {
        return local.storage.length;
      },
      setItem: (key, value) => {
        if (quotaExceeded && key === "t3code:composer-drafts:v1") {
          throw new DOMException("full", "QuotaExceededError");
        }
        local.storage.setItem(key, value);
      },
    };
    await carryBackOrbicientStorage({ localStorage: flaky });
    expect(local.storage.getItem("t3code:composer-drafts:v1")).toBeNull();
    quotaExceeded = false;
    await carryBackOrbicientStorage({ localStorage: flaky });
    expect(local.storage.getItem("t3code:composer-drafts:v1")).toBe("draft");
  });

  it("a theme saved under Orbicient's id is read under T3's id", async () => {
    const local = createStorageStub({
      "orbicient:theme": "orbicient",
      "orbicient:theme-halves:v1": JSON.stringify({ light: "orbicient", dark: "iris" }),
    });
    await carryBackOrbicientStorage({ localStorage: local.storage });
    expect(local.storage.getItem("t3code:theme")).toBe("t3-chat");
    expect(JSON.parse(local.storage.getItem("t3code:theme-halves:v1") ?? "null")).toEqual({
      light: "t3-chat",
      dark: "iris",
    });
    expect(local.storage.getItem("orbicient:theme")).toBe("orbicient");
  });

  it("a draft's default OpenCode variant is read under T3's id", async () => {
    const draft = JSON.stringify({
      modelSelection: { options: [{ id: "variant", value: "orbicient:default" }] },
      prompt: 'quotes {"value":"orbicient:default"} as text',
    });
    const local = createStorageStub({ "orbicient:composer-drafts:v1": draft });
    await carryBackOrbicientStorage({ localStorage: local.storage });
    expect(JSON.parse(local.storage.getItem("t3code:composer-drafts:v1") ?? "null")).toEqual({
      modelSelection: { options: [{ id: "variant", value: "t3:default" }] },
      prompt: 'quotes {"value":"orbicient:default"} as text',
    });
  });

  it("starts without the copy when storage is blocked", async () => {
    const blocked = {
      get localStorage(): Storage {
        throw new DOMException("blocked", "SecurityError");
      },
    };
    await expect(carryBackOrbicientStorage(blocked)).resolves.toBeUndefined();
  });
});
