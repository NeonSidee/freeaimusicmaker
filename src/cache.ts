// Keeps downloaded model bytes in the browser's Cache Storage, so the model
// downloads once and later songs start straight away. Works inside workers.
import type { ModelCacheStorage } from "@zeon.net/ace-step-webgpu/core";

export const CACHE_NAME = "songgen-models-v1";
const KEY_ORIGIN = "https://model-cache.invalid/";

export class BrowserCacheStorage implements ModelCacheStorage {
  private cache: Promise<Cache> | undefined;
  private disabled = false;

  private open(): Promise<Cache> {
    this.cache ??= caches.open(CACHE_NAME);
    return this.cache;
  }

  private url(key: string): string {
    return KEY_ORIGIN + encodeURIComponent(key);
  }

  async get(key: string): Promise<ArrayBuffer | undefined> {
    if (this.disabled) return undefined;
    try {
      const hit = await (await this.open()).match(this.url(key));
      return hit ? await hit.arrayBuffer() : undefined;
    } catch {
      return undefined;
    }
  }

  async set(key: string, data: ArrayBuffer): Promise<void> {
    if (this.disabled) return;
    try {
      // Response copies the bytes, so the engine keeps its buffer.
      await (await this.open()).put(this.url(key), new Response(data));
    } catch (error) {
      // Usually a full disk. Generation still works, it just won't be cached.
      console.warn("Model cache write failed; continuing without cache", error);
      this.disabled = true;
    }
  }

  async delete(key: string): Promise<void> {
    await (await this.open()).delete(this.url(key));
  }

  async clear(): Promise<void> {
    this.cache = undefined;
    await caches.delete(CACHE_NAME);
  }

  async keys(): Promise<readonly string[]> {
    const requests = await (await this.open()).keys();
    return requests.map((r) => decodeURIComponent(r.url.slice(KEY_ORIGIN.length)));
  }
}
