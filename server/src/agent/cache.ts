/**
 * agent/cache.ts — the ONE act-cache.
 *
 * Key: `${url_pathname}:${fingerprint}` where fingerprint is the hash of
 * visible element labels that captureSnapshot() produces. This is stable
 * across minor DOM churn (new data-hanzi-ids, React re-renders) but distinct
 * when the page structure changes.
 *
 * Value: the sequence of tool+params that the loop executed successfully on
 * that page state, in order. On a cache hit the loop replays these actions
 * without calling the LLM.
 *
 * Backed by a single JSON file per cache directory, in-memory during a run.
 * Writes are atomic (write-then-rename) to avoid partial writes.
 */

import fs from "fs";
import path from "path";
import type { LoopAction } from "./types.js";

export interface CacheEntry {
  key: string;
  actions: LoopAction[];
  url: string;
  updatedAt: string;
}

const FILENAME = "act-cache.json";

export class ActCache {
  private data = new Map<string, CacheEntry>();
  private filePath: string;
  private loaded = false;

  constructor(cacheDir: string) {
    this.filePath = path.join(cacheDir, FILENAME);
  }

  static inMemory(): ActCache {
    const c = new ActCache("");
    c.loaded = true;
    return c;
  }

  private load(): void {
    if (this.loaded || !this.filePath) return;
    this.loaded = true;
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, "utf-8");
        const entries: CacheEntry[] = JSON.parse(raw);
        for (const e of entries) this.data.set(e.key, e);
      }
    } catch {
      // corrupt cache — start fresh
    }
  }

  get(key: string): CacheEntry | undefined {
    this.load();
    return this.data.get(key);
  }

  set(key: string, entry: CacheEntry): void {
    this.load();
    this.data.set(key, entry);
    if (this.filePath) this.persist();
  }

  has(key: string): boolean {
    this.load();
    return this.data.has(key);
  }

  size(): number {
    this.load();
    return this.data.size;
  }

  private persist(): void {
    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = this.filePath + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify([...this.data.values()], null, 2), "utf-8");
      fs.renameSync(tmp, this.filePath);
    } catch {
      // non-fatal — next run will re-learn
    }
  }
}

/** Build the cache key from a snapshot's URL + fingerprint. */
export function makeCacheKey(url: string, fingerprint: string): string {
  let pathname = url;
  try {
    pathname = new URL(url).pathname;
  } catch {
    // use raw url
  }
  return `${pathname}:${fingerprint}`;
}
