// Screenshots of the running demo at fixed sizes. Usage: node demo/scripts/stills.mjs <outDir>
import fs from "node:fs";
import path from "node:path";
import { serve, launch, toRage, toPromo, UA_DESKTOP, UA_PHONE, sleep } from "./lib.mjs";
const out = process.argv[2]; fs.mkdirSync(out, { recursive: true });
const { server, origin } = await serve();
const browser = await launch();
try {
  for (const sz of [
    { name: "desktop", viewport: { width: 1280, height: 832 }, ua: UA_DESKTOP },
    { name: "phone", viewport: { width: 390, height: 844 }, ua: UA_PHONE },
  ]) {
    const ctx = await browser.newContext({ viewport: sz.viewport, deviceScaleFactor: 2, userAgent: sz.ua });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => console.log("pageerror", sz.name, e.message));
    await page.goto(`${origin}/index.html#sandbox`); await sleep(1500);
    await page.screenshot({ path: path.join(out, `${sz.name}-1-demo-sample-site.png`) });

    await page.goto(`${origin}/index.html?bare#replays`);
    await page.locator(".rk-srow").first().waitFor({ timeout: 15000 });
    // On a phone, watch a phone visit so the recording is the same shape as the screen.
    if (sz.name === "phone") await page.locator(".rk-srow").nth(3).click();
    await toRage(page);
    await page.screenshot({ path: path.join(out, `${sz.name}-2-replay.png`), fullPage: sz.name === "phone" });

    await page.goto(`${origin}/index.html?bare#heatmaps`); await page.reload();
    await sleep(3200);
    await page.screenshot({ path: path.join(out, `${sz.name}-3-heatmap-top.png`) });
    if (sz.name === "desktop") {
      await toPromo(page);
      await page.screenshot({ path: path.join(out, `${sz.name}-4-heatmap-hotspot.png`) });
    } else {
      await page.screenshot({ path: path.join(out, `${sz.name}-3-heatmap-full.png`), fullPage: true });
    }
    await ctx.close();
  }
} finally { await browser.close(); server.close(); }
console.log("stills done");
