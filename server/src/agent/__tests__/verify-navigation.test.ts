/**
 * Layer 8 support — verifyNavigation must return the instant the URL changes and
 * only burn the full timeout when navigation never happens. This is the property
 * that makes lowering the per-click wait safe: real navigations are still caught
 * promptly, while non-navigating clicks (modals/accordions/toggles) bound their
 * wasted wait to the (now shorter) timeout.
 */
import { describe, it, expect } from "vitest";
import { verifyNavigation } from "../verify.js";

/** Mock CDP whose location.href walks `urls`, repeating the last entry. */
function urlSequence(urls: string[]) {
  let i = 0;
  return {
    async send(method: string) {
      if (method === "Runtime.evaluate") {
        const url = urls[Math.min(i, urls.length - 1)];
        i++;
        return { result: { value: url } };
      }
      return {};
    },
  };
}

describe("verifyNavigation", () => {
  it("returns as soon as the URL changes, without waiting the full timeout", async () => {
    const cdp = urlSequence(["http://x/a", "http://x/a", "http://x/b"]);
    const start = Date.now();
    const r = await verifyNavigation(cdp as any, "http://x/a", 5000);
    const elapsed = Date.now() - start;
    expect(r.ok).toBe(true);
    expect(elapsed).toBeLessThan(2000);
  });

  it("reports failure when the URL never changes", async () => {
    const cdp = urlSequence(["http://x/a"]);
    const r = await verifyNavigation(cdp as any, "http://x/a", 300);
    expect(r.ok).toBe(false);
  });
});
