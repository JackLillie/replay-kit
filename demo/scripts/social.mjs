// Social preview card (1280x640). Usage: node demo/scripts/social.mjs <outDir>
// Everything on it is real: the timeline is the first visit in demo/seed/seed-sessions.json and the
// picture is a crop of the heatmap dashboard from the running demo.
import fs from "node:fs";
import path from "node:path";
import { serve, launch, toPromo, REPO, UA_DESKTOP, sleep } from "./lib.mjs";

const out = process.argv[2]; fs.mkdirSync(out, { recursive: true });
const seeds = JSON.parse(fs.readFileSync(path.join(REPO, "demo/seed/seed-sessions.json"), "utf8"));
const s = seeds[0];
const start = new Date(s.session.startedAt).getTime();
const total = Math.max(s.session.durationMs, 1);
const lane = (k) => (/^rage/.test(k) ? "rage" : /^dead/.test(k) ? "dead" : k === "milestone" ? "step"
  : ["navigation", "screen_view", "section_view"].includes(k) ? "page" : "click");
const marks = s.markers.filter((m) => m.kind !== "scroll").map((m) => ({
  lane: lane(m.kind), pct: Math.min(100, Math.max(0, ((new Date(m.createdAt).getTime() - start) / total) * 100)),
}));
const LANES = [["click", "Clicks"], ["rage", "Rage clicks"], ["dead", "Dead clicks"]];
const rage = marks.find((m) => m.lane === "rage");
const head = rage ? rage.pct : 70;
const secs = Math.floor(total / 1000);
const fmt = (x) => `0:${String(Math.floor(x)).padStart(2, "0")}`;
const ruler = []; for (let t = 0; t <= secs; t += 5) ruler.push(t);
const font = fs.readFileSync(path.join(REPO, "demo/fonts/archivo-latin-variable.woff2")).toString("base64");

const { server, origin } = await serve();
const browser = await launch();
try {
  // 1. A real crop of the heatmap around the problem button.
  const shotCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, userAgent: UA_DESKTOP });
  const shot = await shotCtx.newPage();
  await shot.goto(`${origin}/index.html?bare#heatmaps`); await shot.reload(); await sleep(2500);
  await shot.getByRole("button", { name: "Phone" }).click(); await sleep(2600);
  await toPromo(shot);
  const clip = await shot.locator(".rk-heat-stage").evaluate((el) => {
    const frame = el.querySelector("iframe");
    const fr = frame.getBoundingClientRect();
    const btn = frame.contentDocument.querySelector('[data-track-id="apply-promo"]').getBoundingClientRect();
    return { x: fr.left - 14, y: fr.top + btn.top - 122, width: fr.width + 28, height: 250 };
  });
  const crop = (await shot.screenshot({ clip })).toString("base64");
  await shotCtx.close();

  // 2. The card.
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: "Archivo"; src: url(data:font/woff2;base64,${font}) format("woff2"); font-weight: 100 900; font-stretch: 62% 125%; }
* { box-sizing: border-box; margin: 0; }
body { width: 1280px; height: 640px; background: #E9ECEF; color: #14181C; font-family: "Archivo", sans-serif; overflow: hidden; position: relative; -webkit-font-smoothing: antialiased; }
.copy { position: absolute; left: 56px; top: 34px; width: 720px; }
h1 { font-size: 124px; line-height: 0.95; font-weight: 800; font-stretch: 70%; letter-spacing: -0.012em; }
.line { margin-top: 14px; font-size: 42px; line-height: 1.1; font-weight: 600; letter-spacing: -0.005em; }
.sub { margin-top: 12px; font-size: 28px; line-height: 1.22; color: #2A3138; font-weight: 450; }
.crop { position: absolute; right: 56px; top: 44px; width: 418px; height: 250px; border: 1px solid #B9C0C7; overflow: hidden; }
.crop img { display: block; width: 418px; height: 250px; }
.tape { position: absolute; left: 56px; right: 56px; bottom: 40px; background: #fff; border: 1px solid #B9C0C7; padding: 12px 28px 16px 24px; }
.grid { display: grid; grid-template-columns: 200px 1fr; }
.labels { padding-top: 38px; }
.label { height: 46px; display: flex; align-items: center; font-size: 28px; font-weight: 480; }
.track { position: relative; }
.ruler { position: relative; height: 38px; font-size: 21px; color: #77818B; font-variant-numeric: tabular-nums; }
.ruler span { position: absolute; top: 6px; transform: translateX(-50%); }
.ruler span:first-child { transform: none; }
.lane { position: relative; height: 46px; border-top: 2px solid #D9DDE1; }
.lane:last-of-type { border-bottom: 2px solid #D9DDE1; }
.tick { position: absolute; top: 9px; width: 6px; height: 28px; margin-left: -3px; background: #14181C; }
.tick.rage { width: 15px; margin-left: -7px; background: #C8281E; }
.tick.dead { width: 13px; margin-left: -6px; background: #C9770A; }
.playhead { position: absolute; top: 8px; bottom: 0; width: 3px; margin-left: -1px; background: #14181C; }
.flag { position: absolute; top: -2px; right: 14px; font-size: 26px; line-height: 1; font-weight: 640; color: #C8281E; white-space: nowrap; background: #fff; padding: 0 4px; }
</style></head><body>
<div class="copy">
  <h1>replay-kit</h1>
  <p class="line">Session replays and heatmaps in your own Postgres.</p>
  <p class="sub">No third-party script.<br>Your AI editor reads the visits over MCP.</p>
</div>
<div class="crop"><img src="data:image/png;base64,${crop}" alt=""></div>
<div class="tape"><div class="grid">
  <div class="labels">${LANES.map(([, l]) => `<div class="label">${l}</div>`).join("")}</div>
  <div class="track">
    <div class="ruler">${ruler.filter((t) => Math.abs((t / secs) * 100 - head) > 26 || (t / secs) * 100 > head).map((t) => `<span style="left:${(t / secs) * 100}%">${fmt(t)}</span>`).join("")}</div>
    ${LANES.map(([k]) => `<div class="lane">${marks.filter((m) => m.lane === k).map((m) => `<i class="tick ${k}" style="left:${m.pct}%"></i>`).join("")}</div>`).join("")}
    <div class="playhead" style="left:${head}%"><div class="flag">rage click on “Apply code”</div></div>
  </div>
</div></div>
</body></html>`;
  for (const [dsf, name] of [[1, "social-preview.png"], [2, "social-preview@2x.png"]]) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 640 }, deviceScaleFactor: dsf });
    const page = await ctx.newPage();
    await page.setContent(html); await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(out, name) });
    await ctx.close();
  }
} finally { await browser.close(); server.close(); }
console.log("social done", (fs.statSync(path.join(out, "social-preview.png")).size / 1024).toFixed(0), "KB");
