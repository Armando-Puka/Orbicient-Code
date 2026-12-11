export const DESKTOP_HANDOVER_MARKER = "orbicient:desktop-handover";
const HANDOVER_TIMEOUT_MS = 10_000;
const MAX_FAILED_STARTS = 3;

interface HandoverStore {
  readonly name: string;
  readonly keyPath: string | string[] | null;
  readonly autoIncrement: boolean;
  readonly indexes: ReadonlyArray<{
    readonly name: string;
    readonly keyPath: string | string[];
    readonly unique: boolean;
    readonly multiEntry: boolean;
  }>;
  readonly keys: ReadonlyArray<IDBValidKey>;
  readonly values: ReadonlyArray<unknown>;
}

/** What the old window address posts: its storage as stored, never JSON. */
export interface HandoverPayload {
  readonly type: "orbicient-handover";
  readonly localStorage: ReadonlyArray<readonly [string, string]>;
  readonly databases: ReadonlyArray<{
    readonly name: string;
    readonly version: number;
    readonly stores: ReadonlyArray<HandoverStore>;
  }>;
}

export interface DesktopHandoverHost {
  /** Set by the desktop preload once the window has moved off T3 Code's address. */
  readonly handoverUrl: string | null;
  readonly storage: Storage;
  readonly indexedDB: IDBFactory;
  readonly openPopup: (url: string) => Window | null;
  readonly listen: (listener: (event: MessageEvent) => void) => () => void;
  readonly timeout: (ms: number, onTimeout: () => void) => () => void;
  readonly reload: () => void;
  readonly log: (message: string) => void;
}

function browserHandoverHost(): DesktopHandoverHost {
  return {
    handoverUrl: window.desktopBridge?.getHandoverUrl?.() ?? null,
    storage: window.localStorage,
    indexedDB: window.indexedDB,
    openPopup: (url) => window.open(url),
    listen: (listener) => {
      window.addEventListener("message", listener);
      return () => window.removeEventListener("message", listener);
    },
    timeout: (ms, onTimeout) => {
      const timer = window.setTimeout(onTimeout, ms);
      return () => window.clearTimeout(timer);
    },
    reload: () => window.location.reload(),
    log: (message) => console.warn(message),
  };
}

const request = <T>(operation: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    operation.addEventListener("success", () => resolve(operation.result));
    operation.addEventListener("error", () => reject(operation.error));
  });

const isPayload = (data: unknown): data is HandoverPayload =>
  typeof data === "object" &&
  data !== null &&
  (data as { type?: unknown }).type === "orbicient-handover";

function waitForPayload(host: DesktopHandoverHost, url: string, popup: Window) {
  // URL.origin is "null" for a scheme the page's engine does not know as standard.
  const legacy = new URL(url);
  const legacyOrigin = `${legacy.protocol}//${legacy.host}`;
  return new Promise<HandoverPayload>((resolve, reject) => {
    const stop = () => {
      unlisten();
      cancel();
    };
    const unlisten = host.listen((event) => {
      if (event.origin !== legacyOrigin || event.source !== popup) return;
      stop();
      if (isPayload(event.data)) resolve(event.data);
      else reject(new Error("The old window address could not read its storage."));
    });
    const cancel = host.timeout(HANDOVER_TIMEOUT_MS, () => {
      stop();
      reject(new Error("The old window address did not answer."));
    });
  });
}

async function writeDatabase(
  factory: IDBFactory,
  database: HandoverPayload["databases"][number],
  exists: boolean,
): Promise<boolean> {
  const opening = factory.open(database.name, exists ? undefined : database.version);
  opening.addEventListener("upgradeneeded", () => {
    for (const store of database.stores) {
      const created = opening.result.createObjectStore(store.name, {
        keyPath: store.keyPath,
        autoIncrement: store.autoIncrement,
      });
      for (const index of store.indexes) {
        created.createIndex(index.name, index.keyPath, {
          unique: index.unique,
          multiEntry: index.multiEntry,
        });
      }
    }
  });
  const db = await request(opening);
  try {
    let added = 0;
    for (const store of database.stores) {
      // A database that already exists here keeps its own shape; a store it lacks is left out.
      if (!db.objectStoreNames.contains(store.name)) continue;
      const writing = db.transaction(store.name, "readwrite");
      const objectStore = writing.objectStore(store.name);
      store.keys.forEach((key, index) => {
        const value = store.values[index];
        const adding =
          store.keyPath === null ? objectStore.add(value, key) : objectStore.add(value);
        adding.addEventListener("success", () => void added++);
        // A record already here wins: the failed add must not abort the others.
        adding.addEventListener("error", (event) => event.preventDefault());
      });
      await new Promise<void>((resolve, reject) => {
        writing.addEventListener("complete", () => resolve());
        writing.addEventListener("abort", () => reject(writing.error));
      });
    }
    return added > 0;
  } finally {
    db.close();
  }
}

async function writeAbsent(host: DesktopHandoverHost, payload: HandoverPayload) {
  let wrote = false;
  for (const [key, value] of payload.localStorage) {
    if (host.storage.getItem(key) !== null) continue;
    host.storage.setItem(key, value);
    wrote = true;
  }
  const existing = new Set((await host.indexedDB.databases()).map((database) => database.name));
  for (const database of payload.databases) {
    if (await writeDatabase(host.indexedDB, database, existing.has(database.name))) wrote = true;
  }
  return wrote;
}

/**
 * Copies the window's storage from T3 Code's old address once, before the app reads any of it.
 * Only absent entries are written and the old copy stays. After three failed starts it gives up.
 */
export async function runDesktopHandover(
  host: DesktopHandoverHost = browserHandoverHost(),
): Promise<"skipped" | "nothing" | "reloading" | "failed"> {
  const url = host.handoverUrl;
  const marker = host.storage.getItem(DESKTOP_HANDOVER_MARKER);
  if (url === null || marker === "done") return "skipped";
  const popup = host.openPopup(url);
  try {
    if (popup === null) throw new Error("The hand-over window did not open.");
    const wrote = await writeAbsent(host, await waitForPayload(host, url, popup));
    host.storage.setItem(DESKTOP_HANDOVER_MARKER, "done");
    if (!wrote) return "nothing";
    host.reload();
    return "reloading";
  } catch (error) {
    const failures = Number(marker?.match(/^failed:(\d+)$/)?.[1] ?? 0) + 1;
    if (failures >= MAX_FAILED_STARTS) {
      host.storage.setItem(DESKTOP_HANDOVER_MARKER, "done");
      host.log(`Gave up handing over the window's storage: ${String(error)}`);
    } else {
      host.storage.setItem(DESKTOP_HANDOVER_MARKER, `failed:${failures}`);
    }
    return "failed";
  } finally {
    popup?.close();
  }
}
