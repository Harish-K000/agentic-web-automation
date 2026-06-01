/**
 * Password Store — per-site generated passwords for autonomous account creation.
 *
 * When the navigator creates an account on a site that has no profile password,
 * it generates a strong password and persists it per host so re-runs reuse the
 * same credential (idempotent sign-up → sign-in). Files live under
 * `.local-agent/credentials/<host>.json` (gitignored). Passwords are NEVER
 * logged — only the host is ever surfaced in events.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { randomBytes } from "crypto";

export interface StoredCredential {
  host: string;
  email?: string;
  password: string;
  createdAt: string;
}

/** Generate a strong password that satisfies common site policies. */
export function generatePassword(): string {
  // 16 url-safe base64 chars + guaranteed upper/lower/digit/symbol.
  const base = randomBytes(12).toString("base64").replace(/[+/=]/g, "");
  return `Aa1!${base}`.slice(0, 20);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return (url || "unknown").toLowerCase().replace(/[^a-z0-9.-]/g, "_");
  }
}

export class PasswordStore {
  private dir: string | null;

  constructor(dir?: string) {
    this.dir = dir ?? null;
    if (this.dir && !existsSync(this.dir)) {
      try {
        mkdirSync(this.dir, { recursive: true });
      } catch {
        this.dir = null; // degrade to in-memory (process-lifetime only)
      }
    }
  }

  private memory = new Map<string, StoredCredential>();

  private fileFor(host: string): string | null {
    if (!this.dir) return null;
    const safe = host.replace(/[^a-z0-9.-]/gi, "_");
    return join(this.dir, `${safe}.json`);
  }

  /** Return the stored credential for a URL's host, or undefined. */
  get(url: string): StoredCredential | undefined {
    const host = hostOf(url);
    const mem = this.memory.get(host);
    if (mem) return mem;
    const file = this.fileFor(host);
    if (file && existsSync(file)) {
      try {
        const cred = JSON.parse(readFileSync(file, "utf8")) as StoredCredential;
        this.memory.set(host, cred);
        return cred;
      } catch {
        /* ignore corrupt file */
      }
    }
    return undefined;
  }

  /**
   * Return an existing credential for the host, or create+persist a new one.
   * `email` is recorded for reference (the email the account was created with).
   */
  getOrCreate(url: string, email?: string): StoredCredential {
    const existing = this.get(url);
    if (existing) return existing;
    const host = hostOf(url);
    const cred: StoredCredential = { host, email, password: generatePassword(), createdAt: new Date().toISOString() };
    this.memory.set(host, cred);
    const file = this.fileFor(host);
    if (file) {
      try {
        writeFileSync(file, JSON.stringify(cred, null, 2), "utf8");
      } catch {
        /* in-memory only if write fails */
      }
    }
    return cred;
  }
}
