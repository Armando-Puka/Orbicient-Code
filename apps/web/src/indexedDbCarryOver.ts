/** One IndexedDB database older builds named after T3: moved to `to`, or only dropped. */
export interface IndexedDbMove {
  readonly from: string;
  /** Absent for a cache, which is deleted and refills on its own. */
  readonly to?: string;
  /** Record keys that carried a T3 name too, renamed as they are copied. */
  readonly renamedKeys?: Readonly<Record<string, string>>;
}

export const INDEXED_DB_MOVES: ReadonlyArray<IndexedDbMove> = [
  {
    from: "t3code:cloud-auth",
    to: "orbicient:device-key",
    renamedKeys: { "relay-dpop-proof-key": "dpop-proof-key" },
  },
  { from: "t3code:connection-runtime", to: "orbicient:connection-runtime" },
  {
    from: "t3code:browser-history:v1",
    to: "orbicient:browser-history:v1",
    renamedKeys: { "t3code:browser-history:v1": "orbicient:browser-history:v1" },
  },
  { from: "t3code:project-favicons" },
];

const OLD_ICON_CACHE = "t3-acp-registry-icons-v1";

const request = <T>(operation: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    operation.addEventListener("success", () => resolve(operation.result));
    operation.addEventListener("error", () => reject(operation.error));
  });

const done = (transaction: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve());
    transaction.addEventListener("error", () => reject(transaction.error));
    transaction.addEventListener("abort", () => reject(transaction.error));
  });

const open = (name: string, version?: number, upgrade?: (db: IDBDatabase) => void) =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const opening = indexedDB.open(name, version);
    opening.addEventListener("upgradeneeded", () => upgrade?.(opening.result));
    opening.addEventListener("success", () => resolve(opening.result));
    opening.addEventListener("error", () => reject(opening.error));
  });

async function readAll(db: IDBDatabase, store: string) {
  const objectStore = db.transaction(store).objectStore(store);
  const [keys, values] = await Promise.all([
    request(objectStore.getAllKeys()),
    request(objectStore.getAll()),
  ]);
  return { keyPath: objectStore.keyPath, keys, values };
}

async function copy(move: IndexedDbMove & { readonly to: string }, resume: boolean) {
  const source = await open(move.from);
  try {
    const stores = [...source.objectStoreNames];
    const schema = stores.map((name) => {
      const store = source.transaction(name).objectStore(name);
      return {
        name,
        keyPath: store.keyPath,
        autoIncrement: store.autoIncrement,
        indexes: [...store.indexNames].map((index) => store.index(index)),
      };
    });
    const target = await open(move.to, source.version, (db) => {
      for (const store of schema) {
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
      }
    });
    try {
      for (const name of stores) {
        const { keyPath, keys, values } = await readAll(source, name);
        const writing = target.transaction(name, "readwrite");
        const store = writing.objectStore(name);
        keys.forEach((key, index) => {
          const renamed = typeof key === "string" ? (move.renamedKeys?.[key] ?? key) : key;
          const add = () =>
            keyPath === null ? store.add(values[index], renamed) : store.add(values[index]);
          if (!resume) {
            add();
            return;
          }
          // An interrupted move can leave the schema and only some records at the new name.
          const existing = store.getKey(renamed);
          existing.onsuccess = () => {
            if (existing.result === undefined) add();
          };
        });
        await done(writing);
        const count = await request(target.transaction(name).objectStore(name).count());
        if (count < keys.length) return false;
      }
      return true;
    } finally {
      target.close();
    }
  } finally {
    source.close();
  }
}

/**
 * Moves IndexedDB databases from their T3 names to Orbicient's before the app opens them, and
 * drops old caches. Records already at their new names win. An old database is deleted only
 * once its copy has been written and read back; nothing absent is ever created.
 */
export async function moveIndexedDbDatabases(moves: ReadonlyArray<IndexedDbMove>): Promise<void> {
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") return;
  const present = new Set((await indexedDB.databases()).map((database) => database.name));
  for (const move of moves) {
    if (!present.has(move.from)) continue;
    try {
      const moved =
        move.to === undefined || (await copy({ ...move, to: move.to }, present.has(move.to)));
      // Not awaited: a tab of an older build may hold the database open and block the delete.
      if (moved) indexedDB.deleteDatabase(move.from);
    } catch {
      // The app starts without that database's data; the old copy stays for a later attempt.
    }
  }
  if (typeof caches !== "undefined") await caches.delete(OLD_ICON_CACHE).catch(() => false);
}
