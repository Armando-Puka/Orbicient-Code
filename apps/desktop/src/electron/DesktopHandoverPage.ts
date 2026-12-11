import type { WindowOpenHandlerResponse } from "electron";

/** The one path T3 Code's old window address still serves. */
export const HANDOVER_PATH = "/handover";
/** Passes the hand-over address to the main window's preload. */
export const HANDOVER_URL_ARGUMENT = "--orbicient-handover-url=";

/**
 * Databases the old address may hold: their T3 names, and the names builds between the storage
 * and scheme renames gave them. Mirrors INDEXED_DB_MOVES in apps/web; caches are left behind.
 */
export const HANDOVER_DATABASE_NAMES = [
  "t3code:cloud-auth",
  "orbicient:device-key",
  "t3code:connection-runtime",
  "orbicient:connection-runtime",
  "t3code:browser-history:v1",
  "orbicient:browser-history:v1",
] as const;

/**
 * Runs in a hidden popup on the old address. It reads storage as stored and opens only databases
 * that already exist (a bare open would create one), then posts the raw payload to the new
 * address alone. Structured clone carries the device key; JSON would turn it into {}.
 */
export function handoverPageScript(targetOrigin: string): string {
  return `(async () => {
  const targetOrigin = ${JSON.stringify(targetOrigin)};
  const names = ${JSON.stringify(HANDOVER_DATABASE_NAMES)};
  const request = (operation) => new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error);
  });
  try {
    const entries = [];
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key !== null) entries.push([key, localStorage.getItem(key)]);
    }
    const present = new Set((await indexedDB.databases()).map((database) => database.name));
    const databases = [];
    for (const name of names) {
      if (!present.has(name)) continue;
      const db = await request(indexedDB.open(name));
      try {
        const stores = [];
        for (const storeName of Array.from(db.objectStoreNames)) {
          const store = db.transaction(storeName).objectStore(storeName);
          const [keys, values] = await Promise.all([request(store.getAllKeys()), request(store.getAll())]);
          const indexes = Array.from(store.indexNames, (indexName) => {
            const index = store.index(indexName);
            return { name: index.name, keyPath: index.keyPath, unique: index.unique, multiEntry: index.multiEntry };
          });
          stores.push({ name: storeName, keyPath: store.keyPath, autoIncrement: store.autoIncrement, indexes, keys, values });
        }
        databases.push({ name, version: db.version, stores });
      } finally {
        db.close();
      }
    }
    window.opener?.postMessage({ type: "orbicient-handover", localStorage: entries, databases }, targetOrigin);
  } catch {
    window.opener?.postMessage({ type: "orbicient-handover-failed" }, targetOrigin);
  }
})();`;
}

/** Answers GET <old scheme>://app/handover with a fixed page; nothing else, no files, no proxy. */
export function serveHandoverPage(request: Request, targetOrigin: string): Response {
  const url = new URL(request.url);
  if (request.method !== "GET" || url.host !== "app" || url.pathname !== HANDOVER_PATH) {
    return new Response(null, { status: 404 });
  }
  const html = `<!doctype html><meta charset="utf-8"><script>${handoverPageScript(targetOrigin)}</script>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'",
    },
  });
}

/** The main window opens only the exact hand-over address, hidden, and without the app's preload. */
export function handoverWindowOpenResponse(
  url: string,
  handoverUrl: string | null,
): WindowOpenHandlerResponse | null {
  if (handoverUrl === null || url !== handoverUrl) return null;
  return {
    action: "allow",
    overrideBrowserWindowOptions: {
      show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    },
  };
}

/** Allows the hand-over popup once per main window: the app opens it before any frame exists. */
export function makeHandoverWindowOpenGate(
  handoverUrl: string | null,
): (url: string) => WindowOpenHandlerResponse | null {
  let opened = false;
  return (url) => {
    if (opened) return null;
    const response = handoverWindowOpenResponse(url, handoverUrl);
    if (response !== null) opened = true;
    return response;
  };
}
