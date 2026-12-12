import { describe, expect, it } from "vite-plus/test";

import { INDEXED_DB_MOVES, moveIndexedDbDatabases } from "./indexedDbCarryOver";

const request = <T>(operation: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    operation.addEventListener("success", () => resolve(operation.result));
    operation.addEventListener("error", () => reject(operation.error));
  });

const openDatabase = (name: string, version: number, upgrade: (db: IDBDatabase) => void) =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const opening = indexedDB.open(name, version);
    opening.addEventListener("upgradeneeded", () => upgrade(opening.result));
    opening.addEventListener("success", () => resolve(opening.result));
    opening.addEventListener("error", () => reject(opening.error));
  });

const put = async (db: IDBDatabase, store: string, value: unknown, key: IDBValidKey) => {
  const transaction = db.transaction(store, "readwrite");
  transaction.objectStore(store).put(value, key);
  await new Promise<void>((resolve) => transaction.addEventListener("complete", () => resolve()));
};

const read = async (name: string, store: string, key: IDBValidKey) => {
  const db = await openDatabase(name, 1, () => {});
  try {
    return await request(db.transaction(store).objectStore(store).get(key));
  } finally {
    db.close();
  }
};

const databaseNames = async () =>
  new Set((await indexedDB.databases()).map((database) => database.name));

const deleteDatabase = (name: string) => request(indexedDB.deleteDatabase(name));

async function storedDeviceKey() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    privateJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  return { privateKey, publicJwk, thumbprint: "thumb" };
}

const deleteMovedDatabases = async () => {
  for (const move of INDEXED_DB_MOVES) {
    await deleteDatabase(move.from);
    if (move.to !== undefined) await deleteDatabase(move.to);
  }
};

/** Starts from no old or new database and leaves none behind. */
const freshDatabases = async (): Promise<AsyncDisposable> => {
  await deleteMovedDatabases();
  return { [Symbol.asyncDispose]: deleteMovedDatabases };
};

describe("moveIndexedDbDatabases", () => {
  it("moves the device key so the same key still signs afterwards", async () => {
    await using _databases = await freshDatabases();
    const old = await openDatabase("t3code:cloud-auth", 1, (db) => db.createObjectStore("keys"));
    const key = await storedDeviceKey();
    await put(old, "keys", key, "relay-dpop-proof-key");
    old.close();

    await moveIndexedDbDatabases(INDEXED_DB_MOVES);

    const moved = (await read("orbicient:device-key", "keys", "dpop-proof-key")) as typeof key;
    expect(moved.privateKey.extractable).toBe(false);
    const data = new TextEncoder().encode("proof");
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      moved.privateKey,
      data,
    );
    const publicKey = await crypto.subtle.importKey(
      "jwk",
      key.publicJwk,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    expect(
      await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, signature, data),
    ).toBe(true);
    expect((await databaseNames()).has("t3code:cloud-auth")).toBe(false);
  });

  it("moves saved connections and browser history with their stores and record keys", async () => {
    await using _databases = await freshDatabases();
    const connections = await openDatabase("t3code:connection-runtime", 5, (db) => {
      db.createObjectStore("catalog");
      db.createObjectStore("query").createIndex("environment-updated", [
        "environmentId",
        "updatedAt",
      ]);
    });
    await put(connections, "catalog", { saved: ["vps"] }, "document");
    connections.close();
    const history = await openDatabase("t3code:browser-history:v1", 1, (db) =>
      db.createObjectStore("history"),
    );
    await put(history, "history", { visits: 3 }, "t3code:browser-history:v1");
    history.close();

    await moveIndexedDbDatabases(INDEXED_DB_MOVES);

    const movedConnections = await openDatabase("orbicient:connection-runtime", 5, () => {});
    expect(movedConnections.version).toBe(5);
    expect([...movedConnections.transaction("query").objectStore("query").indexNames]).toEqual([
      "environment-updated",
    ]);
    expect(
      await request(movedConnections.transaction("catalog").objectStore("catalog").get("document")),
    ).toEqual({ saved: ["vps"] });
    movedConnections.close();
    expect(
      await read("orbicient:browser-history:v1", "history", "orbicient:browser-history:v1"),
    ).toEqual({ visits: 3 });
  });

  it("never creates an old database that does not exist", async () => {
    await using _databases = await freshDatabases();
    await moveIndexedDbDatabases(INDEXED_DB_MOVES);

    const names = await databaseNames();
    for (const move of INDEXED_DB_MOVES) expect(names.has(move.from)).toBe(false);
  });

  it("finishes an interrupted copy without replacing records already at the new name", async () => {
    await using _databases = await freshDatabases();
    const old = await openDatabase("t3code:cloud-auth", 1, (db) => db.createObjectStore("keys"));
    await put(old, "keys", { thumbprint: "old" }, "relay-dpop-proof-key");
    await put(old, "keys", "missing", "second-record");
    old.close();
    const current = await openDatabase("orbicient:device-key", 1, (db) =>
      db.createObjectStore("keys"),
    );
    await put(current, "keys", { thumbprint: "new" }, "dpop-proof-key");
    current.close();

    await moveIndexedDbDatabases(INDEXED_DB_MOVES);

    expect(await read("orbicient:device-key", "keys", "dpop-proof-key")).toEqual({
      thumbprint: "new",
    });
    expect(await read("orbicient:device-key", "keys", "second-record")).toBe("missing");
    expect((await databaseNames()).has("t3code:cloud-auth")).toBe(false);
  });

  it("drops the old favicon cache and moves nothing on a second run", async () => {
    await using _databases = await freshDatabases();
    const favicons = await openDatabase("t3code:project-favicons", 2, (db) =>
      db.createObjectStore("images"),
    );
    favicons.close();

    await moveIndexedDbDatabases(INDEXED_DB_MOVES);
    const afterFirst = await databaseNames();
    await moveIndexedDbDatabases(INDEXED_DB_MOVES);

    expect(afterFirst.has("t3code:project-favicons")).toBe(false);
    expect(afterFirst.has("orbicient:project-favicons")).toBe(false);
    expect(await databaseNames()).toEqual(afterFirst);
  });
});
