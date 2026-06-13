/**
 * perception/screenshot.ts — viewport screenshot via CDP.
 *
 * Used by the Set-of-Marks vision path. Best-effort: returns null on any failure
 * so a screenshot problem never blocks the agent loop. Viewport-only
 * (captureBeyondViewport:false) so the pixels match the viewport-relative element
 * bounds the overlay is drawn from.
 */

import type { CdpLike } from "../browser/cdp.js";

export interface Screenshot {
  /** base64-encoded image data (no data: prefix). */
  data: string;
  /** e.g. "image/png". */
  mediaType: string;
  width: number;
  height: number;
}

export async function captureScreenshot(cdp: CdpLike): Promise<Screenshot | null> {
  try {
    const res = await cdp.send<any>("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    });
    const data = res?.data;
    if (!data) return null;

    let width = 0;
    let height = 0;
    try {
      const m = await cdp.send<any>("Page.getLayoutMetrics");
      const vp = m?.cssLayoutViewport ?? m?.layoutViewport ?? {};
      width = Math.round(vp.clientWidth ?? 0);
      height = Math.round(vp.clientHeight ?? 0);
    } catch {
      // dimensions are best-effort metadata
    }

    return { data, mediaType: "image/png", width, height };
  } catch {
    return null;
  }
}
