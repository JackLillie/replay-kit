// README stills and review screenshots from the running demo. Usage: node stills.mjs <outDir>
import fs from "node:fs";
import path from "node:path";
import { serve, launch, UA_DESKTOP, UA_PHONE, sleep } from "./lib.mjs";
const out = process.argv[2]; fs.mkdirSync(out, { recursive: true });
const { server, origin } = await serve();
const browser = await launch();
async function toRage(page) {
  await page.getByRole("button", { name: "Pause" }).waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: "Pause" }).click();
  const tick = page.locator(".rk-tick-rage").first();
  const b = await tick.boundingBox();
  await page.mouse.click(b.x + b.width / 2 + 3, b.y + 6);
  await page.mouse.move(5, 5); await sleep(700);
}
async function toPromo(page) {
  await sleep(2600);
  await page.locator(".rk-heat-stage").evaluate((el) => {
    const frame = el.querySelector("iframe");
    const btn = frame.contentDocument.querySelector('[data-track-id="apply-promo"]');
    const scale = frame.getBoundingClientRect().width / frame.offsetWidth;
    const y = frame.getBoundingClientRect().top + btn.getBoundingClientRect().top * scale;
    const box = el.getBoundingClientRect();
    el.scrollTop += y - (box.top + box.height * 0.42);
  });
  await sleep(500);
}
try {
  for (const sz of [
    { name: "desktop", viewport: { width: 1280, height: 832 }, dsf: 2, ua: UA_DESKTOP },
    { name: "phone", viewport: { width: 390, height: 844 }, dsf: 2, ua: UA_PHONE },
  ]) {
    for (const theme of sz.name === "desktop" ? ["light"] : ["light"]) {
      const ctx = await browser.newContext({ viewport: sz.viewport, deviceScaleFactor: sz.dsf, userAgent: sz.ua });
      const page = await ctx.newPage();
      page.on("pageerror", (e) => console.log("pageerror", sz.name, e.message));
      await page.goto(`${origin}/index.html#sandbox`); await sleep(1500);
      await page.screenshot({ path: path.join(out, `${sz.name}-1-demo-sample-site.png`) });
      await page.goto(`${origin}/index.html?bare#replays`);
      await toRage(page);
      await page.screenshot({ path: path.join(out, `${sz.name}-2-replay.png`), fullPage: sz.name === "phone" });
      await page.goto(`${origin}/index.html?bare#heatmaps`); await page.reload();
      await sleep(2800);
      await page.screenshot({ path: path.join(out, `${sz.name}-3-heatmap-top.png`) });
      if (sz.name === "desktop") { await toPromo(page); await page.screenshot({ path: path.join(out, `${sz.name}-4-heatmap-hotspot.png`) }); }
      else await page.screenshot({ path: path.join(out, `${sz.name}-3-heatmap-full.png`), fullPage: true });
      await ctx.close();
    }
  }
} finally { await browser.close(); server.close(); }
console.log("stills done");
