// Records the demo's seed visits by really using the sample site through replay-kit/web.
// Usage: node demo/scripts/seed.mjs   -> writes demo/seed/seed-sessions.json
import fs from "node:fs";
import path from "node:path";
import { serve, launch, ordinaryBrowser, REPO, UA_DESKTOP, UA_PHONE, sleep } from "./lib.mjs";

const { server, origin } = await serve(undefined, { "/seed-sessions.json": "[]" });
const browser = await launch();
const out = [];
const id = (name) => `[data-track-id="${name}"]`;

async function aim(page, selector, opts = {}) {
  const el = page.locator(selector).first();
  await el.scrollIntoViewIfNeeded();
  await sleep(opts.settle ?? 320);
  const box = await el.boundingBox();
  const x = box.x + box.width * (opts.rx ?? 0.5);
  const y = box.y + box.height * (opts.ry ?? 0.5);
  await page.mouse.move(x, y, { steps: opts.steps ?? 20 });
  await sleep(opts.hover ?? 200);
  return { x, y };
}
async function click(page, selector, opts = {}) {
  const p = await aim(page, selector, opts);
  await page.mouse.click(p.x, p.y);
  await sleep(opts.after ?? 450);
  return p;
}
// Each visitor hammers their own spot on the button (`rx`), as real people do.
async function hammer(page, selector, times, rx = 0.5) {
  const p = await click(page, selector, { after: 380, rx });
  for (let i = 0; i < times; i++) { await page.mouse.click(p.x + (i % 2), p.y + (i % 2)); await sleep(150); }
  await sleep(900);
}
async function wheel(page, dy, steps = 6) {
  for (let i = 0; i < steps; i++) { await page.mouse.wheel(0, dy / steps); await sleep(100); }
  await sleep(300);
}
async function type(page, selector, text) {
  await click(page, selector, { after: 200 });
  await page.keyboard.type(text, { delay: 60 });
  await sleep(300);
}

const DESKTOP = { width: 1366, height: 768 };
const SMALL_DESKTOP = { width: 1120, height: 640 };
const WIDE = { width: 1536, height: 864 };
const PHONE = { width: 390, height: 844 };
const BIG_PHONE = { width: 412, height: 915 };

// `keep: true` visits keep their recording; the others keep clicks and steps only,
// as they would in production when the recording sample is below 100%.
const VISITS = [
  { name: "desktop: dead click, then rage on Apply code", keep: true, age: 9, viewport: SMALL_DESKTOP, query: "?utm_source=newsletter&utm_campaign=winter-packs",
    run: async (p) => {
      await p.mouse.move(560, 300, { steps: 10 }); await sleep(800);
      await click(p, id("hero-choose-plan"), { after: 800 });
      await wheel(p, -260, 4);
      await click(p, `${id("gpx-v2-badge")} >> nth=1`, { after: 700 });
      await click(p, id("plan-day-hiker"), { rx: 0.3, after: 650 });
      await type(p, id("promo-input"), "SPRING25");
      await hammer(p, id("apply-promo"), 4, 0.87);
      const b = await p.locator(id("email-input")).boundingBox();
      await p.mouse.move(b.x + 180, b.y + 16, { steps: 16 }); await sleep(900);
    } },
  { name: "phone: dead clicks on the format tag", keep: true, age: 41, viewport: PHONE, phone: true, query: "?utm_source=search",
    run: async (p) => {
      await sleep(600); await wheel(p, 520);
      await click(p, id("gpx-v2-badge"), { after: 500 });
      await click(p, `${id("gpx-v2-badge")} >> nth=2`, { after: 700 });
      await wheel(p, 480);
      await click(p, id("plan-day-hiker"), { rx: 0.4, after: 700 });
      await wheel(p, 360); await sleep(800);
    } },
  { name: "desktop: buys with a valid code", keep: true, age: 96, viewport: WIDE, query: "",
    run: async (p) => {
      await sleep(500);
      await click(p, id("hero-choose-plan"), { after: 800 });
      await click(p, id("billing-monthly"), { after: 500 });
      await click(p, id("plan-day-hiker"), { rx: 0.3, after: 600 });
      await type(p, id("promo-input"), "CAIRN10");
      await click(p, id("apply-promo"), { after: 700 });
      await type(p, id("email-input"), "sam@example.org");
      await click(p, id("start-trial-cta"), { after: 900 });
      await click(p, id("confirm-trial-paid"), { after: 900 });
    } },
  { name: "phone: rage on Apply code, then starts checkout", keep: true, age: 183, viewport: PHONE, phone: true, query: "?utm_source=newsletter&utm_campaign=winter-packs",
    run: async (p) => {
      await sleep(500);
      await click(p, id("hero-choose-plan"), { after: 900 });
      await click(p, id("plan-trail-club"), { rx: 0.4, after: 600 });
      await type(p, id("promo-input"), "TRAIL20");
      await hammer(p, id("apply-promo"), 3, 0.7);
      await type(p, id("email-input"), "jo@example.org");
      await click(p, id("start-trial-cta"), { after: 900 });
    } },
  { name: "desktop: reads the questions and leaves", keep: true, age: 312, viewport: { width: 1280, height: 720 }, query: "?utm_source=forum",
    run: async (p) => {
      await sleep(700);
      await click(p, id("hero-inspect-sheets"), { after: 900 });
      await click(p, `${id("gpx-v2-badge")} >> nth=2`, { after: 700 });
      await wheel(p, 900, 9);
      await click(p, `${id("faq-offline")} summary`, { after: 900 });
      await click(p, `${id("faq-devices")} summary`, { after: 1000 });
    } },
  { name: "phone: buys the club plan", age: 540, viewport: BIG_PHONE, phone: true, query: "",
    run: async (p) => {
      await sleep(400); await wheel(p, 620);
      await click(p, id("plan-trail-club"), { rx: 0.4, after: 600 });
      await type(p, id("email-input"), "club@example.org");
      await click(p, id("start-trial-cta"), { after: 900 });
      await click(p, id("confirm-trial-paid"), { after: 800 });
    } },
  { name: "desktop: rage on Apply code, gives up", age: 760, viewport: DESKTOP, query: "?utm_source=newsletter&utm_campaign=winter-packs",
    run: async (p) => {
      await sleep(400);
      await click(p, id("nav-plans"), { after: 700 });
      await click(p, id("plan-trail-club"), { rx: 0.35, after: 500 });
      await type(p, id("promo-input"), "WINTER");
      await hammer(p, id("apply-promo"), 5, 0.92);
    } },
  { name: "desktop: compares plans both ways", age: 1010, viewport: WIDE, query: "?utm_source=search",
    run: async (p) => {
      await sleep(400);
      await click(p, id("hero-choose-plan"), { after: 700 });
      await click(p, id("billing-monthly"), { after: 400 });
      await click(p, id("plan-trail-club"), { rx: 0.3, after: 400 });
      await click(p, id("billing-annual"), { after: 400 });
      await click(p, id("plan-backcountry"), { rx: 0.3, after: 400 });
      await click(p, id("plan-day-hiker"), { rx: 0.3, after: 600 });
    } },
  { name: "phone: taps the format tag and the first plan", age: 1500, viewport: PHONE, phone: true, query: "?utm_source=forum",
    run: async (p) => {
      await sleep(400); await wheel(p, 540);
      await click(p, `${id("gpx-v2-badge")} >> nth=1`, { after: 500 });
      await wheel(p, 460);
      await click(p, id("plan-day-hiker"), { rx: 0.4, after: 500 });
      await click(p, id("billing-monthly"), { after: 500 });
    } },
  { name: "desktop: buys the middle plan", age: 2200, viewport: DESKTOP, query: "",
    run: async (p) => {
      await sleep(400);
      await click(p, id("hero-choose-plan"), { after: 700 });
      await click(p, id("plan-trail-club"), { rx: 0.3, after: 300 });
      await click(p, id("plan-backcountry"), { rx: 0.3, after: 500 });
      await type(p, id("email-input"), "ana@example.org");
      await click(p, id("start-trial-cta"), { after: 800 });
      await click(p, id("confirm-trial-paid"), { after: 700 });
    } },
  { name: "phone: rage on Apply code", age: 3100, viewport: BIG_PHONE, phone: true, query: "?utm_source=newsletter&utm_campaign=winter-packs",
    run: async (p) => {
      await sleep(400);
      await click(p, id("hero-choose-plan"), { after: 800 });
      await click(p, id("plan-day-hiker"), { rx: 0.4, after: 500 });
      await type(p, id("promo-input"), "NEWYEAR");
      await hammer(p, id("apply-promo"), 4, 0.3);
    } },
  { name: "desktop: looks at coverage only", age: 4300, viewport: DESKTOP, query: "?utm_source=search",
    run: async (p) => {
      await sleep(500);
      await click(p, id("nav-coverage"), { after: 800 });
      await click(p, id("gpx-v2-badge"), { after: 600 });
      await wheel(p, 300); await sleep(600);
    } },
];

try {
  for (const def of VISITS) {
    const ua = def.phone ? UA_PHONE : UA_DESKTOP;
    const ctx = await browser.newContext({ viewport: def.viewport, userAgent: ua, locale: "en-GB" });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => console.log("pageerror", def.name, e.message));
    await ordinaryBrowser(ctx, page, { ua, mobile: Boolean(def.phone) });
    // The visit happens on the sample page itself, like a real visitor's.
    await page.goto(`${origin}/plans.html${def.query}`);
    await sleep(1500);
    await def.run(page);
    await sleep(600);
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await sleep(1100);
    const bundles = await page.evaluate(() => window.__REPLAY_KIT_DEMO_STORE__.exportAll());
    if (bundles.length !== 1) console.log("WARN", def.name, "exported", bundles.length);
    for (const b of bundles) {
      b.ageMinutes = def.age;
      if (!def.keep) {
        b.events = [];
        b.session.hasReplay = false; b.session.chunkCount = 0; b.session.totalBytes = 0;
      }
      out.push(b);
      const s = b.session;
      console.log(`${def.name} | ${s.deviceType} | stage ${s.furthestStage} | clicks ${s.clickCount} rage ${s.rageClickCount} dead ${s.deadClickCount} | ${Math.round(s.durationMs / 1000)}s | recording ${s.hasReplay}`);
    }
    await ctx.close();
  }
} finally {
  await browser.close(); server.close();
}
const file = path.join(REPO, "demo", "seed", "seed-sessions.json");
// The visits were recorded against a local server; show the shop's own address instead.
fs.writeFileSync(file, JSON.stringify(out).split(origin).join("https://cairntopo.example"));
console.log("wrote", file, (fs.statSync(file).size / 1024).toFixed(1), "KB,", out.length, "visits");
