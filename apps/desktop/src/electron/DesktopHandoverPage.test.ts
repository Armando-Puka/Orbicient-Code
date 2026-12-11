import { describe, expect, it } from "vite-plus/test";

import {
  HANDOVER_DATABASE_NAMES,
  handoverPageScript,
  handoverWindowOpenResponse,
  makeHandoverWindowOpenGate,
  serveHandoverPage,
} from "./DesktopHandoverPage.ts";
import { getDesktopHandoverUrl } from "./ElectronProtocol.ts";

const NEW_ORIGIN = "orbicient://app";

describe("legacy scheme hand-over page", () => {
  it("the legacy scheme serves only the hand-over page", async () => {
    const page = serveHandoverPage(new Request("t3code://app/handover"), NEW_ORIGIN);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(page.headers.get("content-security-policy")).toBe(
      "default-src 'none'; script-src 'unsafe-inline'",
    );
    expect(await page.text()).toContain(JSON.stringify(NEW_ORIGIN));

    for (const request of [
      new Request("t3code://app/"),
      new Request("t3code://app/index.html"),
      new Request("t3code://app/handover/extra"),
      new Request("t3code://other/handover"),
      new Request("t3code://app/handover", { method: "POST" }),
    ]) {
      expect(serveHandoverPage(request, NEW_ORIGIN).status).toBe(404);
    }
  });

  it("opens the hand-over page on T3's old scheme now that the window has its own", () => {
    expect(getDesktopHandoverUrl(false)).toBe("t3code://app/handover");
    expect(getDesktopHandoverUrl(true)).toBe("t3code-dev://app/handover");
  });

  it("the window-open handler allows only the exact hand-over URL, hidden and without preload", () => {
    const url = "t3code://app/handover";
    const allowed = handoverWindowOpenResponse(url, url);
    expect(allowed).toEqual({
      action: "allow",
      overrideBrowserWindowOptions: {
        show: false,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
      },
    });
    expect(JSON.stringify(allowed)).not.toContain("preload");
    for (const other of [
      "t3code://app/handover?x=1",
      "t3code://app/",
      "https://example.com/",
      "orbicient://app/handover",
    ]) {
      expect(handoverWindowOpenResponse(other, url)).toBeNull();
    }
    expect(handoverWindowOpenResponse(url, null)).toBeNull();
  });
});

describe("hand-over popup gate", () => {
  it("allows the hand-over popup once per start, so no frame can keep opening hidden windows", () => {
    const url = "t3code://app/handover";
    const gate = makeHandoverWindowOpenGate(url);
    expect(gate("https://example.com/")).toBeNull();
    expect(gate(url)).toEqual(handoverWindowOpenResponse(url, url));
    expect(gate(url)).toBeNull();
    expect(makeHandoverWindowOpenGate(null)(url)).toBeNull();
  });
});

describe("hand-over page script", () => {
  function runPage(input: {
    readonly storage: Record<string, string>;
    readonly databases: Record<string, Record<string, Record<string, unknown>>>;
  }) {
    const opened: Array<{ name: string; version: number | undefined }> = [];
    const posted: Array<{ message: unknown; targetOrigin: string }> = [];
    const keys = Object.keys(input.storage);
    const succeed = <T>(result: T) => {
      const request: { result: T; onsuccess?: () => void; onerror?: () => void } = { result };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    };
    const indexedDB = {
      databases: async () => Object.keys(input.databases).map((name) => ({ name, version: 1 })),
      open: (name: string, version?: number) => {
        opened.push({ name, version });
        const stores = input.databases[name] ?? {};
        return succeed({
          version: 1,
          objectStoreNames: Object.keys(stores),
          close: () => {},
          transaction: (storeName: string) => ({
            objectStore: () => ({
              keyPath: null,
              autoIncrement: false,
              indexNames: [],
              getAllKeys: () => succeed(Object.keys(stores[storeName] ?? {})),
              getAll: () => succeed(Object.values(stores[storeName] ?? {})),
            }),
          }),
        });
      },
    };
    const window = {
      opener: { postMessage: (_message: unknown, _targetOrigin: string): void => {} },
    };
    const localStorage = {
      length: keys.length,
      key: (index: number) => keys[index] ?? null,
      getItem: (key: string) => input.storage[key] ?? null,
    };
    const done = new Promise<void>((resolve) => {
      window.opener.postMessage = (message: unknown, targetOrigin: string) => {
        posted.push({ message, targetOrigin });
        resolve();
      };
    });
    new Function("window", "localStorage", "indexedDB", handoverPageScript(NEW_ORIGIN))(
      window,
      localStorage,
      indexedDB,
    );
    return { done, opened, posted };
  }

  it("the hand-over page never creates a database", async () => {
    const page = runPage({
      storage: { "t3code:theme": "dark" },
      databases: {
        "t3code:cloud-auth": { keys: { "relay-dpop-proof-key": { publicJwk: "jwk" } } },
        "someone-else": { things: { a: 1 } },
      },
    });
    await page.done;

    expect(page.opened).toEqual([{ name: "t3code:cloud-auth", version: undefined }]);
    expect(page.posted).toEqual([
      {
        targetOrigin: NEW_ORIGIN,
        message: {
          type: "orbicient-handover",
          localStorage: [["t3code:theme", "dark"]],
          databases: [
            {
              name: "t3code:cloud-auth",
              version: 1,
              stores: [
                {
                  name: "keys",
                  keyPath: null,
                  autoIncrement: false,
                  indexes: [],
                  keys: ["relay-dpop-proof-key"],
                  values: [{ publicJwk: "jwk" }],
                },
              ],
            },
          ],
        },
      },
    ]);
    expect(HANDOVER_DATABASE_NAMES).toContain("orbicient:device-key");
  });
});
