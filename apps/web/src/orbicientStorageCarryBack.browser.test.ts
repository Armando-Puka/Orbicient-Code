import { carryBackOrbicientStorage } from "@t3tools/client-runtime/orbicient-storage-carry-back";
import { describe, expect, it } from "vite-plus/test";

const NAMES = [
  "orbicient:device-key",
  "t3code:cloud-auth",
  "orbicient:connection-runtime",
  "t3code:connection-runtime",
  "orbicient:browser-history:v1",
  "t3code:browser-history:v1",
];

const settle = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });

const openDatabase = (name: string, version: number, upgrade: (db: IDBDatabase) => void) =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const opening = indexedDB.open(name, version);
    opening.addEventListener("upgradeneeded", () => upgrade(opening.result));
    opening.addEventListener("success", () => resolve(opening.result));
    opening.addEventListener("error", () => reject(opening.error));
  });

const write = async (db: IDBDatabase, store: string, value: unknown, key?: IDBValidKey) => {
  const transaction = db.transaction(store, "readwrite");
  await settle(transaction.objectStore(store).put(value, key));
};

const read = async (name: string, store: string, key: IDBValidKey) => {
  const db = await openDatabase(name, 1, () => undefined);
  try {
    return await settle(db.transaction(store).objectStore(store).get(key));
  } finally {
    db.close();
  }
};

const databaseNames = async () => (await indexedDB.databases()).map((database) => database.name);

const freshDatabases = async (): Promise<AsyncDisposable> => {
  const clear = () => {
    localStorage.clear();
    return Promise.all(NAMES.map((name) => settle(indexedDB.deleteDatabase(name)))).then(
      () => undefined,
    );
  };
  await clear();
  return { [Symbol.asyncDispose]: clear };
};

describe("Orbicient database carry-back", () => {
  it("the device key still signs under T3's database and record names", async () => {
    await using _databases = await freshDatabases();
    const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
      "sign",
      "verify",
    ]);
    const db = await openDatabase("orbicient:device-key", 1, (created) =>
      created.createObjectStore("keys"),
    );
    await write(db, "keys", { privateKey: key.privateKey, thumbprint: "thumb" }, "dpop-proof-key");
    db.close();

    await carryBackOrbicientStorage({ indexedDB });

    const copied = (await read("t3code:cloud-auth", "keys", "relay-dpop-proof-key")) as {
      privateKey: CryptoKey;
      thumbprint: string;
    };
    expect(copied.thumbprint).toBe("thumb");
    const data = new TextEncoder().encode("proof");
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      copied.privateKey,
      data,
    );
    expect(
      await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        key.publicKey,
        signature,
        data,
      ),
    ).toBe(true);
    expect(await databaseNames()).toContain("orbicient:device-key");
  });

  it("copies saved connections with their stores, index and version", async () => {
    await using _databases = await freshDatabases();
    const db = await openDatabase("orbicient:connection-runtime", 5, (created) => {
      created.createObjectStore("catalog");
      created
        .createObjectStore("query", { keyPath: "id" })
        .createIndex("environment-updated", ["environmentId", "updatedAt"]);
    });
    await write(db, "catalog", { connections: ["remote-1"] }, "document");
    await write(db, "query", { id: "q1", environmentId: "env", updatedAt: 1 });
    db.close();

    await carryBackOrbicientStorage({ indexedDB });

    const copied = await openDatabase("t3code:connection-runtime", 5, () => undefined);
    try {
      expect(copied.version).toBe(5);
      expect([...copied.objectStoreNames].toSorted()).toEqual(["catalog", "query"]);
      const query = copied.transaction("query").objectStore("query");
      expect([...query.indexNames]).toEqual(["environment-updated"]);
      expect(await settle(query.get("q1"))).toEqual({
        id: "q1",
        environmentId: "env",
        updatedAt: 1,
      });
      expect(
        await settle(copied.transaction("catalog").objectStore("catalog").get("document")),
      ).toEqual({ connections: ["remote-1"] });
    } finally {
      copied.close();
    }
  });

  it("never creates a database the first fork did not leave, and T3's copy wins", async () => {
    await using _databases = await freshDatabases();
    const orbicient = await openDatabase("orbicient:browser-history:v1", 1, (created) =>
      created.createObjectStore("history"),
    );
    await write(orbicient, "history", ["old"], "orbicient:browser-history:v1");
    orbicient.close();
    const t3 = await openDatabase("t3code:browser-history:v1", 1, (created) =>
      created.createObjectStore("history"),
    );
    await write(t3, "history", ["newer"], "t3code:browser-history:v1");
    t3.close();

    await carryBackOrbicientStorage({ indexedDB });
    await carryBackOrbicientStorage({ indexedDB });

    expect(await read("t3code:browser-history:v1", "history", "t3code:browser-history:v1")).toEqual(
      ["newer"],
    );
    const names = await databaseNames();
    expect(names).not.toContain("t3code:cloud-auth");
    expect(names).not.toContain("t3code:connection-runtime");
  });

  it("a value deleted after the carry-back stays deleted on the next start", async () => {
    await using _databases = await freshDatabases();
    const db = await openDatabase("orbicient:device-key", 1, (created) =>
      created.createObjectStore("keys"),
    );
    await write(db, "keys", { thumbprint: "thumb" }, "dpop-proof-key");
    db.close();
    await carryBackOrbicientStorage({ indexedDB, localStorage });
    expect(await databaseNames()).toContain("t3code:cloud-auth");

    await settle(indexedDB.deleteDatabase("t3code:cloud-auth"));
    await carryBackOrbicientStorage({ indexedDB, localStorage });

    const names = await databaseNames();
    expect(names).not.toContain("t3code:cloud-auth");
    expect(names).toContain("orbicient:device-key");
  });
});
