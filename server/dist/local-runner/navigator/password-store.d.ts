/**
 * Password Store — per-site generated passwords for autonomous account creation.
 *
 * When the navigator creates an account on a site that has no profile password,
 * it generates a strong password and persists it per host so re-runs reuse the
 * same credential (idempotent sign-up → sign-in). Files live under
 * `.local-agent/credentials/<host>.json` (gitignored). Passwords are NEVER
 * logged — only the host is ever surfaced in events.
 */
export interface StoredCredential {
    host: string;
    email?: string;
    password: string;
    createdAt: string;
}
/** Generate a strong password that satisfies common site policies. */
export declare function generatePassword(): string;
export declare class PasswordStore {
    private dir;
    constructor(dir?: string);
    private memory;
    private fileFor;
    /** Return the stored credential for a URL's host, or undefined. */
    get(url: string): StoredCredential | undefined;
    /**
     * Return an existing credential for the host, or create+persist a new one.
     * `email` is recorded for reference (the email the account was created with).
     */
    getOrCreate(url: string, email?: string): StoredCredential;
}
