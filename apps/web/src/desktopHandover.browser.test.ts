import { describe, expect, it } from "vite-plus/test";

import {
  DESKTOP_HANDOVER_MARKER,
  runDesktopHandover,
  type DesktopHandoverHost,
  type HandoverPayload,
} from "./desktopHandover";

const HANDOVER_URL = "t3code://app/handover";
const LEGACY_ORIGIN = "t3code://app";
const DATABASE = "t3code:cloud-auth";

const request = <T>(operation: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    operation.addEventListener("success", () => resolve(operation.result));
    operation.addEventListener("error", () => reject(operation.error));
  });

async function readRecord(name: string, store: string, key: IDBValidKey) {
  const db = await request(indexedDB.open(name));
  try {
    return await request(db.transaction(store).objectStore(store).get(key));
  } finally {
    db.close();
  }
}

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const entries = new Map(Object.entries(initial));
  return {
    get length() {
      return entries.size;
    },
    clear: () => entries.clear(),
    key: (index) => [...entries.keys()][index] ?? null,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, value),
    removeItem: (key) => void entries.delete(key),
  };
}

function fakeHost(overrides: Partial<DesktopHandoverHost> = {}) {
  const fakePopup = { closed: false, close: () => void (fakePopup.closed = true) };
  const popup = fakePopup as unknown as Window;
  const listeners = new Set<(event: MessageEvent) => void>();
  let fireTimeout = () => {};
  const calls = { opened: [] as string[], reloads: 0, logs: [] as string[] };
  const host: DesktopHandoverHost = {
    handoverUrl: HANDOVER_URL,
    storage: memoryStorage(),
    indexedDB,
    openPopup: (url) => {
      calls.opened.push(url);
      return popup;
    },
    listen: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    timeout: (_ms, onTimeout) => {
      fireTimeout = onTimeout;
      return () => {};
    },
    reload: () => void calls.reloads++,
    log: (message) => void calls.logs.push(message),
    ...overrides,
  };
  const deliver = (data: unknown, origin = LEGACY_ORIGIN, source: unknown = popup) => {
    for (const listener of listeners) {
      listener({ data, origin, source } as MessageEvent);
    }
  };
  return { host, popup, calls, deliver, timeOut: () => fireTimeout() };
}

const payload = (overrides: Partial<HandoverPayload> = {}): HandoverPayload => ({
  type: "orbicient-handover",
  localStorage: [
    ["t3code:theme", "dark"],
    ["t3code:ui-state:v1", "old layout"],
  ],
  databases: [
    {
      name: DATABASE,
      version: 1,
      stores: [
        {
          name: "keys",
          keyPath: null,
          autoIncrement: false,
          indexes: [],
          keys: ["relay-dpop-proof-key"],
          values: [{ publicJwk: { kty: "EC" }, thumbprint: "thumb" }],
        },
      ],
    },
  ],
  ...overrides,
});

const tick = () => new Promise<void>((resolve) => queueMicrotask(resolve));

const scratchDatabase = () => ({
  [Symbol.asyncDispose]: async () => {
    await request(indexedDB.deleteDatabase(DATABASE));
  },
});

describe("desktop hand-over", () => {
  it("does nothing on web or when done", async () => {
    const web = fakeHost({ handoverUrl: null });
    expect(await runDesktopHandover(web.host)).toBe("skipped");
    expect(web.calls.opened).toEqual([]);

    const done = fakeHost({ storage: memoryStorage({ [DESKTOP_HANDOVER_MARKER]: "done" }) });
    expect(await runDesktopHandover(done.host)).toBe("skipped");
    expect(done.calls.opened).toEqual([]);
  });

  it("the receiver ignores messages from any other origin or window", async () => {
    await using _database = scratchDatabase();
    const fake = fakeHost();
    const running = runDesktopHandover(fake.host);
    await tick();
    fake.deliver(payload(), "https://evil.test");
    fake.deliver(payload(), LEGACY_ORIGIN, {});
    await tick();
    expect(fake.host.storage.getItem("t3code:theme")).toBeNull();

    fake.deliver(payload());
    expect(await running).toBe("reloading");
    expect(fake.host.storage.getItem("t3code:theme")).toBe("dark");
  });

  it("writes only absent entries", async () => {
    await using _database = scratchDatabase();
    const fake = fakeHost({ storage: memoryStorage({ "t3code:theme": "light" }) });
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const opening = indexedDB.open(DATABASE, 1);
      opening.addEventListener("upgradeneeded", () => opening.result.createObjectStore("keys"));
      opening.addEventListener("success", () => resolve(opening.result));
      opening.addEventListener("error", () => reject(opening.error));
    });
    const writing = db.transaction("keys", "readwrite");
    writing.objectStore("keys").put({ thumbprint: "newer" }, "relay-dpop-proof-key");
    await new Promise((resolve) => writing.addEventListener("complete", resolve));
    db.close();

    const running = runDesktopHandover(fake.host);
    await tick();
    fake.deliver(payload());
    expect(await running).toBe("reloading");

    expect(fake.host.storage.getItem("t3code:theme")).toBe("light");
    expect(fake.host.storage.getItem("t3code:ui-state:v1")).toBe("old layout");
    expect(await readRecord(DATABASE, "keys", "relay-dpop-proof-key")).toEqual({
      thumbprint: "newer",
    });
  });

  it("sets done and reloads once after copying", async () => {
    await using _database = scratchDatabase();
    const fake = fakeHost();
    const running = runDesktopHandover(fake.host);
    await tick();
    fake.deliver(payload());

    expect(await running).toBe("reloading");
    expect(fake.calls.opened).toEqual([HANDOVER_URL]);
    expect(fake.calls.reloads).toBe(1);
    expect(fake.popup.closed).toBe(true);
    expect(fake.host.storage.getItem(DESKTOP_HANDOVER_MARKER)).toBe("done");
    expect(await readRecord(DATABASE, "keys", "relay-dpop-proof-key")).toEqual({
      publicJwk: { kty: "EC" },
      thumbprint: "thumb",
    });

    const empty = fakeHost();
    const nothing = runDesktopHandover(empty.host);
    await tick();
    empty.deliver(payload({ localStorage: [], databases: [] }));
    expect(await nothing).toBe("nothing");
    expect(empty.calls.reloads).toBe(0);
    expect(empty.host.storage.getItem(DESKTOP_HANDOVER_MARKER)).toBe("done");
  });

  it("counts a failed attempt and gives up after three starts", async () => {
    const storage = memoryStorage();
    for (const attempt of [1, 2]) {
      const fake = fakeHost({ storage });
      const running = runDesktopHandover(fake.host);
      await tick();
      fake.timeOut();
      expect(await running).toBe("failed");
      expect(storage.getItem(DESKTOP_HANDOVER_MARKER)).toBe(`failed:${attempt}`);
      expect(fake.popup.closed).toBe(true);
    }

    const blocked = fakeHost({ storage, openPopup: () => null });
    expect(await runDesktopHandover(blocked.host)).toBe("failed");
    expect(storage.getItem(DESKTOP_HANDOVER_MARKER)).toBe("done");
    expect(blocked.calls.logs).toHaveLength(1);
  });
});
