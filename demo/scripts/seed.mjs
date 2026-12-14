// Records the demo's seed sessions by really using the sample site through replay-kit/web.
// Usage: node seed.mjs  -> writes demo/seed/seed-sessions.json
import fs from "node:fs";
import path from "node:path";
import { serve, launch, ordinaryBrowser, REPO, UA_DESKTOP, UA_PHONE, sleep } from "./lib.mjs";

const { server, origin } = await serve(undefined, { "/seed-sessions.json": "[]" });
const browser = await launch();
const out = [];

async function human(page, frame, selector, opts = {}) {
  const el = frame.locator(selector).first();
  await el.scrollIntoViewIfNeeded();
  await sleep(opts.settle ?? 350);
  const box = await el.boundingBox();
  const x = box.x + box.width * (opts.rx ?? 0.5);
  const y = box.y + box.height * (opts.ry ?? 0.5);
  await page.mouse.move(x, y, { steps: opts.steps ?? 22 });
  await sleep(opts.hover ?? 220);
  return { x, y };
}
async function click(page, frame, selector, opts = {}) {
  const p = await human(page, frame, selector, opts);
  await page.mouse.click(p.x, p.y);
  await sleep(opts.after ?? 500);
  return p;
}
async function wheel(page, dy, steps = 6) {
  for (let i = 0; i < steps; i++) { await page.mouse.wheel(0, dy / steps); await sleep(110); }
  await sleep(350);
}

const SESSIONS = [
  { name: "desktop-promo-rage", ageMinutes: 9, viewport: { width: 1280, height: 800 }, ua: UA_DESKTOP, query: "?utm_source=newsletter&utm_campaign=winter-packs",
    run: async (page, f) => {
      await page.mouse.move(640, 300, { steps: 10 }); await sleep(900);
      await click(page, f, '[data-track-id="hero-choose-plan"]', { after: 900 });
      await click(page, f, '[data-track-id="plan-day-hiker"]', { rx: 0.3, after: 700 });
      await wheel(page, 420);
      await click(page, f, '[data-track-id="promo-input"]', { after: 250 });
      await page.keyboard.type("SPRING25", { delay: 70 }); await sleep(350);
      const p = await click(page, f, '[data-track-id="apply-promo"]', { after: 420 });
      await sleep(500);
      for (let i = 0; i < 4; i++) { await page.mouse.click(p.x + (i % 2), p.y + (i % 2)); await sleep(150); }
      await sleep(1100);
      await page.mouse.move(p.x - 260, p.y + 120, { steps: 18 }); await sleep(900);
    } },
  { name: "phone-dead-click", ageMinutes: 41, viewport: { width: 390, height: 844 }, ua: UA_PHONE, query: "?utm_source=search",
    run: async (page, f) => {
      await sleep(700); await wheel(page, 520);
      await click(page, f, '[data-track-id="gpx-v2-badge"]', { after: 500 });
      await click(page, f, '[data-track-id="gpx-v2-badge"] >> nth=0', { after: 800 });
      await wheel(page, 500);
      await click(page, f, '[data-track-id="plan-day-hiker"]', { rx: 0.4, after: 700 });
      await wheel(page, 380); await sleep(900);
    } },
  { name: "desktop-paid", ageMinutes: 96, viewport: { width: 1440, height: 900 }, ua: UA_DESKTOP, query: "",
    run: async (page, f) => {
      await sleep(600);
      await click(page, f, '[data-track-id="hero-choose-plan"]', { after: 800 });
      await click(page, f, '[data-track-id="billing-monthly"]', { after: 500 });
      await click(page, f, '[data-track-id="plan-day-hiker"]', { rx: 0.3, after: 600 });
      await wheel(page, 420);
      await click(page, f, '[data-track-id="promo-input"]', { after: 200 });
      await page.keyboard.type("CAIRN10", { delay: 60 });
      await click(page, f, '[data-track-id="apply-promo"]', { after: 700 });
      await click(page, f, '[data-track-id="email-input"]', { after: 200 });
      await page.keyboard.type("sam@example.org", { delay: 45 });
      await click(page, f, '[data-track-id="start-trial-cta"]', { after: 900 });
      await click(page, f, '[data-track-id="confirm-trial-paid"]', { after: 1000 });
    } },
  { name: "phone-promo-rage", ageMinutes: 183, viewport: { width: 390, height: 844 }, ua: UA_PHONE, query: "?utm_source=newsletter&utm_campaign=winter-packs",
    run: async (page, f) => {
      await sleep(600);
      await click(page, f, '[data-track-id="hero-choose-plan"]', { after: 900 });
      await click(page, f, '[data-track-id="plan-backcountry"]', { rx: 0.4, after: 600 });
      await wheel(page, 460);
      await click(page, f, '[data-track-id="promo-input"]', { after: 200 });
      await page.keyboard.type("TRAIL20", { delay: 70 });
      const p = await click(page, f, '[data-track-id="apply-promo"]', { after: 380 });
      for (let i = 0; i < 3; i++) { await page.mouse.click(p.x + i, p.y); await sleep(160); }
      await sleep(900);
      await click(page, f, '[data-track-id="email-input"]', { after: 200 });
      await page.keyboard.type("jo@example.org", { delay: 45 });
      await click(page, f, '[data-track-id="start-trial-cta"]', { after: 1000 });
    } },
  { name: "desktop-browse", ageMinutes: 312, viewport: { width: 1280, height: 720 }, ua: UA_DESKTOP, query: "?utm_source=forum",
    run: async (page, f) => {
      await sleep(800);
      await click(page, f, '[data-track-id="hero-inspect-sheets"]', { after: 900 });
      await click(page, f, '[data-track-id="gpx-v2-badge"] >> nth=2', { after: 700 });
      await wheel(page, 900, 9);
      await click(page, f, '[data-track-id="faq-offline"] summary', { after: 900 });
      await click(page, f, '[data-track-id="faq-devices"] summary', { after: 1100 });
    } },
  { name: "phone-paid", ageMinutes: 540, viewport: { width: 412, height: 915 }, ua: UA_PHONE, query: "",
    run: async (page, f) => {
      await sleep(500); await wheel(page, 620);
      await click(page, f, '[data-track-id="plan-rescue-club"]', { rx: 0.4, after: 600 });
      await wheel(page, 420);
      await click(page, f, '[data-track-id="email-input"]', { after: 200 });
      await page.keyboard.type("club@example.org", { delay: 45 });
      await click(page, f, '[data-track-id="start-trial-cta"]', { after: 900 });
      await click(page, f, '[data-track-id="confirm-trial-paid"]', { after: 900 });
    } },
];

try {
  for (const def of SESSIONS) {
    const ctx = await browser.newContext({ viewport: def.viewport, userAgent: def.ua, locale: "en-GB", hasTouch: false });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => console.log("pageerror", def.name, e.message));
    await ordinaryBrowser(ctx, page, { ua: def.ua, mobile: def.ua === UA_PHONE });
    // The visit happens on the sample page itself (not inside the demo shell), like a real visitor.
    await page.goto(`${origin}/plans.html${def.query}`);
    await sleep(1800);
    await def.run(page, page.mainFrame());
    await sleep(700);
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await sleep(1200);
    const bundles = await page.evaluate(() => window.__REPLAY_KIT_DEMO_STORE__.exportAll());
    if (bundles.length !== 1) console.log("WARN", def.name, "exported", bundles.length);
    for (const b of bundles) {
      b.ageMinutes = def.ageMinutes;
      out.push(b);
      console.log(def.name, "| events", b.events.length, "| markers", b.markers.length, "| stage", b.session.furthestStage,
        "| rage", b.session.rageClickCount, "| dead", b.session.deadClickCount, "| dur", b.session.durationMs, "| replay", b.session.hasReplay);
    }
    await ctx.close();
  }
} finally {
  await browser.close(); server.close();
}
const file = path.join(REPO, "demo", "seed", "seed-sessions.json");
// The visits were recorded against a local server; show the shop's own address instead.
fs.writeFileSync(file, JSON.stringify(out).split(origin).join("https://cairntopo.example"));
console.log("wrote", file, (fs.statSync(file).size / 1024).toFixed(1), "KB");
