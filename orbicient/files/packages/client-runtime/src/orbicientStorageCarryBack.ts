import { DEFAULT_VARIANT_CHOICE_ID } from "@t3tools/shared/model";
import { T3_CHAT_THEME } from "@t3tools/shared/themePalettes";

// The first Orbicient fork renamed T3's browser storage (t3code:, t3code., t3:, t3.) to
// orbicient: and orbicient. names. This build reads T3's names again, so each such value is
// copied back once, only where T3's name is still empty. The Orbicient copy stays.

// Outside the orbicient: and orbicient. names, so the marker itself is never copied.
export const ORBICIENT_CARRY_BACK_MARKER = "orbicient-storage-carried-back";

/** The first fork's names whose T3 name is `t3:` or `t3.`; every other one came from `t3code`. */
const STORAGE_PREFIX_RULES: ReadonlyArray<readonly [from: string, to: string]> = [
  ["orbicient.issues.", "t3.issues."],
  ["orbicient.pullRequests.", "t3.pullRequests."],
  ["orbicient.backgroundActivity.", "t3.backgroundActivity."],
  ["orbicient:chatgpt-sharing-welcome:", "t3:chatgpt-sharing-welcome:"],
  ["orbicient:", "t3code:"],
  ["orbicient.", "t3code."],
];

// These caches list storage names inside their values, so a copy would point at Orbicient names.
const UNCOPIED_STORAGE_PREFIXES = [
  "orbicient.pullRequests.recentDetails",
  "orbicient.pullRequests.detail:",
  "orbicient.pullRequests.listScopes",
  "orbicient.pullRequests.listScope:",
  "orbicient.pullRequests.list:",
];

/** The name this build reads for a key the first fork wrote, or undefined for any other key. */
export const t3StorageName = (key: string): string | undefined => {
  if (UNCOPIED_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix))) return undefined;
  const rule = STORAGE_PREFIX_RULES.find(([from]) => key.startsWith(from));
  return rule ? rule[1] + key.slice(rule[0].length) : undefined;
};

const ORBICIENT_THEME_ID = "orbicient";
const THEME_KEY = "t3code:theme";
const THEME_HALVES_KEY = "t3code:theme-halves:v1";
// A whole JSON member: inside a JSON string every quote is escaped, so quoted text never matches.
const ORBICIENT_VARIANT_MEMBER = '"value":"orbicient:default"';
const T3_VARIANT_MEMBER = `"value":${JSON.stringify(DEFAULT_VARIANT_CHOICE_ID)}`;

const carriedThemeId = (themeId: unknown) =>
  themeId === ORBICIENT_THEME_ID ? T3_CHAT_THEME.id : themeId;

/** A stored value with the first fork's theme id and default variant under T3's names. */
const carriedValue = (target: string, value: string): string => {
  if (target === THEME_KEY) return String(carriedThemeId(value));
  if (target === THEME_HALVES_KEY) {
    try {
      const halves: unknown = JSON.parse(value);
      if (typeof halves !== "object" || halves === null) return value;
      return JSON.stringify(
        Object.fromEntries(
          Object.entries(halves).map(([mode, themeId]) => [mode, carriedThemeId(themeId)]),
        ),
      );
    } catch {
      return value;
    }
  }
  return value.replaceAll(ORBICIENT_VARIANT_MEMBER, T3_VARIANT_MEMBER);
};

export interface OrbicientDatabaseCopy {
  readonly from: string;
  readonly to: string;
  /** Record keys the first fork renamed too. */
  readonly renamedKeys?: Readonly<Record<string, string>>;
}

export const ORBICIENT_DATABASE_COPIES: ReadonlyArray<OrbicientDatabaseCopy> = [
  {
    from: "orbicient:device-key",
    to: "t3code:cloud-auth",
    renamedKeys: { "dpop-proof-key": "relay-dpop-proof-key" },
  },
  { from: "orbicient:connection-runtime", to: "t3code:connection-runtime" },
  {
    from: "orbicient:browser-history:v1",
    to: "t3code:browser-history:v1",
    renamedKeys: { "orbicient:browser-history:v1": "t3code:browser-history:v1" },
  },
];

/** Copies each value it can; returns false if any copy failed. */
const copyStorage = (storage: Storage): boolean => {
  let copied = true;
  const keys: Array<string> = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (key !== null) keys.push(key);
  }
  for (const key of keys) {
    const target = t3StorageName(key);
    if (target === undefined) continue;
    try {
      const value = storage.getItem(key);
      if (value !== null && storage.getItem(target) === null) {
        storage.setItem(target, carriedValue(target, value));
      }
    } catch {
      // Near the quota this value stays under its Orbicient name only; the others still copy.
      copied = false;
    }
  }
  return copied;
};

const request = <T>(operation: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    operation.addEventListener("success", () => resolve(operation.result));
    operation.addEventListener("error", () => reject(operation.error));
  });

const open = (
  factory: IDBFactory,
  name: string,
  version?: number,
  upgrade?: (db: IDBDatabase) => void,
) =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const opening = factory.open(name, version);
    opening.addEventListener("upgradeneeded", () => upgrade?.(opening.result));
    opening.addEventListener("success", () => resolve(opening.result));
    opening.addEventListener("error", () => reject(opening.error));
  });

const copyDatabase = async (factory: IDBFactory, copy: OrbicientDatabaseCopy) => {
  const source = await open(factory, copy.from);
  try {
    const stores = [...source.objectStoreNames].map((name) => {
      const store = source.transaction(name).objectStore(name);
      return {
        name,
        keyPath: store.keyPath,
        autoIncrement: store.autoIncrement,
        indexes: [...store.indexNames].map((indexName) => store.index(indexName)),
      };
    });
    const contents = await Promise.all(
      stores.map(async ({ name }) => {
        const store = source.transaction(name).objectStore(name);
        const [keys, values] = await Promise.all([
          request(store.getAllKeys()),
          request(store.getAll()),
        ]);
        return { name, keys, values };
      }),
    );
    // Stores and records are written in the creating upgrade, so a failed copy leaves no database.
    const target = await open(factory, copy.to, source.version, (db) => {
      for (const store of stores) {
        const created = db.createObjectStore(store.name, {
          keyPath: store.keyPath,
          autoIncrement: store.autoIncrement,
        });
        for (const index of store.indexes) {
          created.createIndex(index.name, index.keyPath, {
            unique: index.unique,
            multiEntry: index.multiEntry,
          });
        }
        const content = contents.find(({ name }) => name === store.name);
        content?.values.forEach((value, position) => {
          if (store.keyPath !== null) {
            created.put(value);
            return;
          }
          const key = content.keys[position];
          created.put(value, typeof key === "string" ? (copy.renamedKeys?.[key] ?? key) : key);
        });
      }
    });
    target.close();
  } finally {
    source.close();
  }
};

const copyDatabases = async (factory: IDBFactory): Promise<boolean> => {
  if (typeof factory.databases !== "function") return true;
  let copied = true;
  const present = new Set((await factory.databases()).map((database) => database.name));
  for (const copy of ORBICIENT_DATABASE_COPIES) {
    if (!present.has(copy.from) || present.has(copy.to)) continue;
    try {
      await copyDatabase(factory, copy);
    } catch {
      // The app starts without this database's values; the Orbicient copy is untouched.
      copied = false;
    }
  }
  return copied;
};

const isCarriedBack = (scope: { readonly localStorage?: Storage }) => {
  try {
    return scope.localStorage?.getItem(ORBICIENT_CARRY_BACK_MARKER) != null;
  } catch {
    return false;
  }
};

/**
 * Copies the first fork's browser storage to T3's names, once: after the first pass in which
 * every copy succeeded, a marker stops later starts from bringing back values the user has since
 * deleted. Run before anything reads storage.
 */
export const carryBackOrbicientStorage = async (
  scope: {
    readonly localStorage?: Storage;
    readonly sessionStorage?: Storage;
    readonly indexedDB?: IDBFactory;
  } = globalThis,
): Promise<void> => {
  if (isCarriedBack(scope)) return;
  let copied = true;
  for (const name of ["localStorage", "sessionStorage"] as const) {
    try {
      const storage = scope[name];
      if (storage && !copyStorage(storage)) copied = false;
    } catch {
      // Blocked storage: the app starts without the copied values.
      copied = false;
    }
  }
  try {
    if (scope.indexedDB && !(await copyDatabases(scope.indexedDB))) copied = false;
  } catch {
    // An unreadable database list leaves every database where it is.
    copied = false;
  }
  // A failed copy is tried again on the next start, still only into empty names.
  if (!copied) return;
  try {
    scope.localStorage?.setItem(ORBICIENT_CARRY_BACK_MARKER, "done");
  } catch {
    // Without the marker the next start copies again, still only into empty names.
  }
};
