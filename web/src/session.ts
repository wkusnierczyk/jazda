/**
 * This browser's pairing: the device token, kept in a `TokenStore` and read by the backend client
 * at each request. A `401` to a request that carried the token means the backend no longer knows
 * it (this browser was unpaired from another device, or its user ended): the session forgets it,
 * and the app asks for a code again.
 */
import { type Api, ApiError } from "./api";
import type { TokenStore } from "./token-store";

export type SessionEvent = "paired" | "unpaired" | "expired";

export class Session {
  private current: string | undefined;
  private readonly listeners = new Set<(event: SessionEvent) => void>();

  constructor(
    private readonly store: TokenStore,
    token?: string,
  ) {
    this.current = token;
  }

  /** Reads the stored token; a store that fails to read leaves the browser unpaired. */
  static async open(store: TokenStore): Promise<Session> {
    let token: string | undefined;
    try {
      token = await store.load();
    } catch (error) {
      console.warn("The stored pairing could not be read:", error);
    }
    return new Session(store, token);
  }

  get token(): string | undefined {
    return this.current;
  }

  get paired(): boolean {
    return this.current !== undefined;
  }

  /** Whether the pairing outlives the page. */
  get persistent(): boolean {
    return this.store.persistent;
  }

  /** Keeps a new token. It is used at once; a store that fails to write keeps it for this page only. */
  async pair(token: string): Promise<boolean> {
    this.current = token;
    let kept = this.store.persistent;
    try {
      await this.store.save(token);
    } catch (error) {
      console.warn("The pairing could not be stored:", error);
      kept = false;
    }
    this.emit("paired");
    return kept;
  }

  /**
   * Forgets the token: `unpaired` when the user unpaired this browser, `expired` when the backend
   * refused it. Given `token`, only that one: an answer that comes late, after this browser has
   * paired again, leaves the new pairing be.
   */
  async forget(event: Exclude<SessionEvent, "paired"> = "unpaired", token?: string): Promise<void> {
    if (this.current === undefined || (token !== undefined && token !== this.current)) return;
    const forgotten = this.current;
    this.current = undefined;
    try {
      await this.store.clear(forgotten);
    } catch (error) {
      console.warn("The stored pairing could not be cleared:", error);
    }
    this.emit(event);
  }

  /**
   * The backend refused `token`. Another tab, or the installed app, may have paired since and
   * stored a new token: then this tab takes it, rather than asking for a code and pairing again
   * over it. Otherwise it forgets the refused one.
   */
  private async expire(token: string): Promise<void> {
    let stored: string | undefined;
    try {
      stored = await this.store.load();
    } catch {
      stored = undefined;
    }
    if (stored !== undefined && stored !== token) {
      if (this.current !== token) return;
      this.current = stored;
      this.emit("paired");
      return;
    }
    await this.forget("expired", token);
  }

  subscribe(listener: (event: SessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** The client, with a `401` to a request that carried this session's token forgetting it. */
  guard(api: Api): Api {
    const request = async <T>(method: Parameters<Api["request"]>[0], path: string, body?: unknown): Promise<T> => {
      const sent = this.current;
      try {
        return await api.request<T>(method, path, body);
      } catch (error) {
        if (error instanceof ApiError && error.status === 401 && sent !== undefined) {
          await this.expire(sent);
        }
        throw error;
      }
    };
    return { request, health: () => request("GET", "/api/health") };
  }

  private emit(event: SessionEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}
