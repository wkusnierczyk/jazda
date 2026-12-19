/**
 * Where this browser keeps its device token: IndexedDB.
 *
 * Not `localStorage`, because a service worker cannot read it, and web push (0.2.0) will: a
 * worker renewing its push subscription (`pushsubscriptionchange`) must tell the backend, with the
 * token, while no page is open. IndexedDB is the one store a page and its worker share.
 *
 * A browser that refuses IndexedDB (some private windows) gets a store in memory: the app works,
 * and asks for a code again on the next visit. `persistent` says which one it got.
 */

export interface TokenStore {
  /** False when the token lasts only as long as the page. */
  readonly persistent: boolean;
  load(): Promise<string | undefined>;
  save(token: string): Promise<void>;
  /**
   * Deletes the token; given `token`, only if the stored one is that one, checked and deleted in
   * one step. Every tab and the installed app share the store: a tab that learns late that its
   * token is gone must not delete the one another tab has paired with since.
   */
  clear(token?: string): Promise<void>;
}

export const DB_NAME = "jazda";
export const DB_VERSION = 1;
export const STORE = "device";
export const TOKEN_KEY = "token";

export function memoryStore(): TokenStore {
  let token: string | undefined;
  return {
    persistent: false,
    load: () => Promise.resolve(token),
    save: (value) => {
      token = value;
      return Promise.resolve();
    },
    clear: (only) => {
      if (only === undefined || only === token) token = undefined;
      return Promise.resolve();
    },
  };
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error("IndexedDB request failed"));
    };
  });
}

function openDb(factory: IDBFactory): Promise<IDBDatabase> {
  const request = factory.open(DB_NAME, DB_VERSION);
  request.onupgradeneeded = () => {
    if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
  };
  return done(request);
}

/** One transaction on the store, resolved with `work`'s request's result once it has committed. */
function run<T>(db: IDBDatabase, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = work(tx.objectStore(STORE));
    tx.oncomplete = () => {
      resolve(request.result);
    };
    tx.onerror = () => {
      reject(tx.error ?? new Error("IndexedDB transaction failed"));
    };
    tx.onabort = () => {
      reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    };
  });
}

/** The IndexedDB store, or the memory one when IndexedDB is missing or refuses to open. */
export async function openTokenStore(
  factory: IDBFactory | undefined = "indexedDB" in globalThis ? globalThis.indexedDB : undefined,
): Promise<TokenStore> {
  if (factory === undefined) return memoryStore();
  let db: IDBDatabase;
  try {
    db = await openDb(factory);
  } catch (error) {
    console.warn("IndexedDB unavailable; the pairing lasts until the page closes:", error);
    return memoryStore();
  }
  return {
    persistent: true,
    load: async () => {
      const value: unknown = await run(db, "readonly", (store) => store.get(TOKEN_KEY));
      return typeof value === "string" && value !== "" ? value : undefined;
    },
    save: async (token) => {
      await run(db, "readwrite", (store) => store.put(token, TOKEN_KEY));
    },
    clear: async (only) => {
      await run(db, "readwrite", (store) => {
        if (only === undefined) return store.delete(TOKEN_KEY);
        // Read and delete in the one transaction, so no other tab's write comes between them.
        const read = store.get(TOKEN_KEY);
        read.onsuccess = () => {
          if (read.result === only) store.delete(TOKEN_KEY);
        };
        return read;
      });
    },
  };
}
