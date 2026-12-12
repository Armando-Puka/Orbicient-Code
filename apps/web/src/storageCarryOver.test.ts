// @effect-diagnostics nodeBuiltinImport:off - Reads the source tree to prove no old key name is left.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import indexHtml from "../index.html?raw";

const bootScript = (() => {
  const match = indexHtml.match(/<script>([\s\S]*?)<\/script>/);
  if (!match?.[1]) throw new Error("Could not find the inline boot script in index.html");
  return match[1];
})();

function memoryStorage(initial: Record<string, string>, quota = Number.POSITIVE_INFINITY) {
  const entries = new Map(Object.entries(initial));
  const used = () =>
    [...entries].reduce((total, [key, value]) => total + key.length + value.length, 0);
  return {
    entries,
    get length() {
      return entries.size;
    },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      const previous = entries.get(key);
      const growth =
        key.length + value.length - (previous === undefined ? 0 : key.length + previous.length);
      if (used() + growth > quota) throw new DOMException("full", "QuotaExceededError");
      entries.set(key, value);
    },
    removeItem: (key: string) => void entries.delete(key),
  };
}

const storageSize = (entries: Record<string, string>) =>
  Object.entries(entries).reduce((total, [key, value]) => total + key.length + value.length, 0);

function boot(
  local: Record<string, string>,
  session: Record<string, string> = {},
  localQuota = Number.POSITIVE_INFINITY,
) {
  const localStorage = memoryStorage(local, localQuota);
  const sessionStorage = memoryStorage(session);
  const classes = new Set<string>();
  const documentElement = {
    dataset: {} as Record<string, string | undefined>,
    classList: {
      add: (name: string) => void classes.add(name),
      remove: (name: string) => void classes.delete(name),
      toggle: (name: string, force?: boolean) => {
        const next = force ?? !classes.has(name);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
    },
    style: { backgroundColor: "", setProperty: () => {} },
  };
  const fakeDocument = { documentElement, querySelectorAll: () => [] };
  const fakeWindow = { localStorage, sessionStorage, matchMedia: () => ({ matches: false }) };
  new Function("window", "document", "CSS", bootScript)(fakeWindow, fakeDocument, {
    supports: () => true,
  });
  return {
    local: Object.fromEntries(localStorage.entries),
    session: Object.fromEntries(sessionStorage.entries),
    isDark: classes.has("dark"),
    themeId: documentElement.dataset.themeId,
  };
}

describe("browser storage carry-over", () => {
  it("moves a value too big to hold twice, and every key after it, when storage is nearly full", () => {
    const local = {
      "t3code:composer-drafts:v1": "x".repeat(600),
      "t3code:ui-state:v1": "layout",
      "t3code.fileExplorerOpen": "true",
    };

    const result = boot(local, {}, storageSize(local) + 20);

    expect(result.local).toEqual({
      "orbicient:composer-drafts:v1": "x".repeat(600),
      "orbicient:ui-state:v1": "layout",
      "orbicient.fileExplorerOpen": "true",
    });
  });

  it("keeps a value under its old name when even its new name does not fit", () => {
    const local = { "t3code:composer-drafts:v1": "x".repeat(600) };

    expect(boot(local, {}, storageSize(local)).local).toEqual(local);
  });

  it("moves every old key to its new name and removes the old one", () => {
    const result = boot(
      {
        "t3code:ui-state:v1": "a",
        "t3code.fileExplorerOpen": "b",
        "t3:chatgpt-sharing-welcome:v1": "c",
        "t3.issues.savedViews": "d",
        chat_thread_sidebar_open: "e",
      },
      { "t3code:dismissed-app-modal-entries": "f" },
    );

    expect(result.local).toEqual({
      "orbicient:ui-state:v1": "a",
      "orbicient.fileExplorerOpen": "b",
      "orbicient:chatgpt-sharing-welcome:v1": "c",
      "orbicient.issues.savedViews": "d",
      chat_thread_sidebar_open: "e",
    });
    expect(result.session).toEqual({ "orbicient:dismissed-app-modal-entries": "f" });
  });

  it("never overwrites a key that already has its new name", () => {
    const result = boot({ "t3code:ui-state:v1": "old", "orbicient:ui-state:v1": "new" });

    expect(result.local).toEqual({ "orbicient:ui-state:v1": "new" });
  });

  it("runs again without changing anything", () => {
    const first = boot({ "t3code:ui-state:v1": "a", "t3.issues.preferences": "b" });
    const second = boot(first.local);

    expect(second.local).toEqual(first.local);
  });

  it("drops the pull-request caches that store key names", () => {
    const result = boot({
      "t3.pullRequests.recentDetails": '["t3.pullRequests.detail:x"]',
      "t3.pullRequests.detail:x": "{}",
      "t3.pullRequests.listScopes": '["t3.pullRequests.listScope:y"]',
      "t3.pullRequests.listScope:y": "{}",
      "t3.pullRequests.list:z": "{}",
      "t3.pullRequests.savedViews": "kept",
    });

    expect(result.local).toEqual({ "orbicient.pullRequests.savedViews": "kept" });
  });

  it("reads a theme saved under its T3 name as Orbicient's", () => {
    expect(boot({ "orbicient:theme": "t3-chat" }).themeId).toBe("orbicient");
  });

  it("carries the theme before the boot script reads it", () => {
    expect(boot({ "t3code:theme": "dark" }).isDark).toBe(true);
  });
});

describe("storage key names in the source", () => {
  it("leaves no T3-named storage key for the carry-over to miss", () => {
    const roots = ["src", "../../packages/client-runtime/src"].map((root) =>
      NodePath.join(import.meta.dirname, "..", root),
    );
    const offenders: Array<string> = [];
    const walk = (directory: string) => {
      for (const entry of NodeFS.readdirSync(directory, { withFileTypes: true })) {
        const full = NodePath.join(directory, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "node_modules") walk(full);
          continue;
        }
        if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
        if (entry.name === "storageCarryOver.test.ts") continue;
        const text = NodeFS.readFileSync(full, "utf8");
        for (const match of text.matchAll(/["'`](t3code[:.]|t3[:.](?=[A-Za-z]))(\S*)/g)) {
          const rest = match[2] ?? "";
          // Later steps move these databases, and t3.json is a project file, not storage.
          if (
            /^(json|connection-runtime|cloud-auth|browser-history:v1|project-favicons)\b/.test(rest)
          ) {
            continue;
          }
          offenders.push(`${NodePath.relative(process.cwd(), full)}: ${match[0]}`);
        }
      }
    };
    for (const root of roots) walk(root);

    expect(offenders).toEqual([]);
  });

  it("leaves no T3-named storage key in the real-app scenarios and their fixtures", () => {
    const offenders: Array<string> = [];
    const walk = (directory: string) => {
      for (const entry of NodeFS.readdirSync(directory, { withFileTypes: true })) {
        const full = NodePath.join(directory, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!/\.(?:ts|js)$/.test(entry.name)) continue;
        const text = NodeFS.readFileSync(full, "utf8");
        for (const match of text.matchAll(/["'](t3code[:.]|t3[:.](?=[A-Za-z]))(\S*)/g)) {
          if (/^json\b/.test(match[2] ?? "")) continue;
          offenders.push(`${NodePath.relative(process.cwd(), full)}: ${match[0]}`);
        }
      }
    };
    for (const root of ["scripts/scenarios", "scripts/fixtures"]) {
      walk(NodePath.join(import.meta.dirname, "../../..", root));
    }

    expect(offenders).toEqual([]);
  });
});
