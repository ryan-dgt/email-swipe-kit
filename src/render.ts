// Screenshot an email's HTML in Cloudflare Browser Rendering (headless Chrome, JavaScript off).
// Saves to R2: the full email (for Notion), a hero crop (Notion card cover) and tiles (for Claude).
import puppeteer from "@cloudflare/puppeteer";
import type { RenderCfg } from "./settings";

export interface Shots {
  fullKey: string;
  fullBytes: number;
  heroKey: string;
  tileKeys: string[];
  /** Rendered height in CSS px, and whether the screenshot stopped short of it. */
  cssHeight: number;
  truncated: boolean;
}

const NOTION_LIMIT = 4.8 * 1024 * 1024; // free workspaces take 5 MiB per upload

/** Lazy images never load in a headless capture with JS off; make them eager. */
export function prepareHtml(html: string): string {
  let s = html.replace(/\sloading\s*=\s*["']?lazy["']?/gi, "");
  // A white page behind emails that assume one.
  if (!/<html[\s>]/i.test(s)) s = `<html><head><meta charset="utf-8"></head><body>${s}</body></html>`;
  return s;
}

export async function renderEmail(binding: unknown, store: R2Bucket, html: string, base: string, cfg: RenderCfg): Promise<Shots> {
  const browser = await puppeteer.launch(binding as any);
  try {
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setViewport({ width: cfg.width, height: 1000, deviceScaleFactor: cfg.deviceScaleFactor });
    await page.setContent(prepareHtml(html), { waitUntil: "networkidle0", timeout: cfg.waitMs }).catch(() => undefined);

    const cdp = await page.createCDPSession();
    const metrics: any = await cdp.send("Page.getLayoutMetrics");
    const cssHeight = Math.max(200, Math.ceil(metrics.cssContentSize?.height ?? metrics.contentSize?.height ?? 1000));
    const cap = Math.min(cssHeight, cfg.maxCssHeight);
    const dpr = cssHeight > cfg.longPageAboveCssPx ? cfg.longPageDeviceScaleFactor : cfg.deviceScaleFactor;

    // Make the whole email "on screen" so every image loads, then let the network settle.
    await page.setViewport({ width: cfg.width, height: cap, deviceScaleFactor: dpr });
    await page.waitForNetworkIdle({ idleTime: 600, timeout: Math.min(cfg.waitMs, 10000) }).catch(() => undefined);

    const shot = async (y: number, h: number, quality: number, scale = 1) =>
      (await page.screenshot({
        type: "jpeg",
        quality,
        clip: { x: 0, y, width: cfg.width, height: h, scale },
        captureBeyondViewport: true,
      })) as Uint8Array;

    let full = await shot(0, cap, cfg.jpegQuality);
    if (full.byteLength > NOTION_LIMIT) full = await shot(0, cap, 60, 1 / dpr); // 1x pixels
    if (full.byteLength > NOTION_LIMIT) full = await shot(0, cap, 45, 0.75 / dpr);

    const hero = await shot(0, Math.min(cfg.heroCssHeight, cap), 80);

    const tileKeys: string[] = [];
    const tileScale = cfg.tilePixelRatio / dpr;
    for (let y = 0, i = 1; y < cap && i <= cfg.maxTiles; y += cfg.tileCssHeight, i++) {
      const h = Math.min(cfg.tileCssHeight, cap - y);
      if (h < 40) break;
      const t = await shot(y, h, 70, tileScale);
      const key = `${base}/tile-${i}.jpg`;
      await store.put(key, t, { httpMetadata: { contentType: "image/jpeg" } });
      tileKeys.push(key);
    }

    const fullKey = `${base}/full.jpg`;
    const heroKey = `${base}/hero.jpg`;
    await store.put(fullKey, full, { httpMetadata: { contentType: "image/jpeg" } });
    await store.put(heroKey, hero, { httpMetadata: { contentType: "image/jpeg" } });
    return { fullKey, fullBytes: full.byteLength, heroKey, tileKeys, cssHeight, truncated: cssHeight > cap || cssHeight > cfg.tileCssHeight * cfg.maxTiles };
  } finally {
    await browser.close().catch(() => undefined);
  }
}
