// Social preview card (1280x640). The picture is the product's own event timeline, drawn from the
// first visit in demo/seed/seed-sessions.json. Usage: node demo/scripts/social.mjs <outDir>
import fs from "node:fs";
import path from "node:path";
import { launch, REPO } from "./lib.mjs";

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
const LANES = [["click", "Clicks"], ["rage", "Rage clicks"], ["dead", "Dead clicks"], ["step", "Funnel steps"]];
const rage = marks.find((m) => m.lane === "rage");
const head = rage ? Math.min(99, rage.pct + 1.1) : 70;
const secs = Math.round(total / 1000);
const fmt = (x) => `0:${String(Math.round(x)).padStart(2, "0")}`;
const ruler = []; for (let t = 0; t <= secs; t += 5) ruler.push(t);
const font = fs.readFileSync(path.join(REPO, "demo/fonts/archivo-latin-variable.woff2")).toString("base64");

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: "Archivo"; src: url(data:font/woff2;base64,${font}) format("woff2"); font-weight: 100 900; font-stretch: 62% 125%; }
* { box-sizing: border-box; margin: 0; }
body { width: 1280px; height: 640px; background: #FFFFFF; color: #14181C; font-family: "Archivo", sans-serif; overflow: hidden; border: 4px solid #14181C; -webkit-font-smoothing: antialiased; }
h1 { padding: 30px 56px 0; font-size: 128px; line-height: 0.95; font-weight: 800; font-stretch: 70%; letter-spacing: -0.012em; }
.line { padding: 14px 56px 0; font-size: 43px; line-height: 1.14; font-weight: 580; letter-spacing: -0.005em; }
.sub { padding: 8px 56px 0; font-size: 31px; line-height: 1.25; color: #4A535C; font-weight: 440; }
.tape { position: absolute; left: 4px; right: 4px; bottom: 4px; padding: 0 56px 30px; }
.grid { display: grid; grid-template-columns: 250px 1fr; }
.labels { padding-top: 36px; }
.tape .grid { margin-top: 44px; }
.label { height: 54px; display: flex; align-items: center; font-size: 31px; color: #14181C; font-weight: 480; }
.track { position: relative; margin-right: 8px; }
.ruler { position: relative; height: 36px; font-size: 23px; color: #77818B; font-variant-numeric: tabular-nums; }
.ruler span { position: absolute; top: 2px; transform: translateX(-50%); }
.ruler span:first-child { transform: none; }
.lane { position: relative; height: 54px; border-top: 2px solid #D9DDE1; }
.lane:last-of-type { border-bottom: 2px solid #D9DDE1; }
.tick { position: absolute; top: 11px; width: 6px; height: 32px; margin-left: -2px; background: #14181C; }
.tick.rage { width: 11px; margin-left: -5px; background: #C8281E; }
.tick.dead { width: 11px; margin-left: -5px; background: #C9770A; }
.tick.page { top: 16px; width: 10px; height: 10px; margin-left: -5px; background: #77818B; }
.tick.step { top: 17px; width: 20px; height: 20px; margin-left: -10px; transform: rotate(45deg); }
.playhead { position: absolute; top: 6px; bottom: 0; width: 3px; margin-left: -1px; background: #14181C; }
.playhead::before { content: ""; position: absolute; top: 0; left: -8px; width: 19px; height: 12px; background: #14181C; }
.flag { position: absolute; top: -38px; right: -10px; font-size: 30px; line-height: 1; font-weight: 640; color: #C8281E; white-space: nowrap; }
</style></head><body>
<h1>replay-kit</h1>
<p class="line">Session replays and heatmaps in your own Postgres.</p>
<p class="sub">No third-party script. Your AI editor reads the visits over MCP.</p>
<div class="tape"><div class="grid">
  <div class="labels">${LANES.map(([, l]) => `<div class="label">${l}</div>`).join("")}</div>
  <div class="track">
    <div class="ruler">${ruler.map((t) => `<span style="left:${(t / secs) * 100}%">${fmt(t)}</span>`).join("")}</div>
    ${LANES.map(([k]) => `<div class="lane">${marks.filter((m) => m.lane === k).map((m) => `<i class="tick ${k}" style="left:${m.pct}%"></i>`).join("")}</div>`).join("")}
    <div class="playhead" style="left:${head}%"><div class="flag">rage click on “Apply code”</div></div>
  </div>
</div></div>
</body></html>`;
fs.writeFileSync(path.join(out, "social-preview.html"), html);
const browser = await launch();
try {
  for (const [dsf, name] of [[1, "social-preview.png"], [2, "social-preview@2x.png"]]) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 640 }, deviceScaleFactor: dsf });
    const page = await ctx.newPage();
    await page.setContent(html); await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(out, name) });
    await ctx.close();
  }
} finally { await browser.close(); }
console.log("social done", (fs.statSync(path.join(out, "social-preview.png")).size / 1024).toFixed(0), "KB");
