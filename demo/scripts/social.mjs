// Social preview card (1280x640). The picture is the product's own event tape, drawn from a real
// demo session in demo/seed/seed-sessions.json. Usage: node social.mjs <outDir>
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
const LANES = [["click", "Clicks"], ["rage", "Rage clicks"], ["dead", "Dead clicks"], ["page", "Pages, sections"], ["step", "Funnel steps"]];
const rage = marks.find((m) => m.lane === "rage");
const head = rage ? Math.min(99, rage.pct + 1.1) : 70;
const secs = Math.round(total / 1000);
const fmt = (x) => `0:${String(Math.round(x)).padStart(2, "0")}`;
const ruler = []; for (let t = 0; t <= secs; t += 5) ruler.push(t);
const font = fs.readFileSync(path.join(REPO, "demo/fonts/archivo-latin-variable.woff2")).toString("base64");

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: "Archivo"; src: url(data:font/woff2;base64,${font}) format("woff2"); font-weight: 100 900; font-stretch: 62% 125%; }
* { box-sizing: border-box; margin: 0; }
body { width: 1280px; height: 640px; background: #FFFFFF; color: #14181C; font-family: "Archivo", sans-serif; overflow: hidden; -webkit-font-smoothing: antialiased; }
.top { padding: 50px 64px 0; display: flex; justify-content: space-between; align-items: flex-start; }
h1 { font-size: 132px; line-height: 0.95; font-weight: 800; font-stretch: 70%; letter-spacing: -0.012em; }
.install { font-family: ui-monospace, Menlo, monospace; font-size: 21px; color: #4A535C; padding-top: 20px; white-space: nowrap; }
.line { padding: 20px 64px 0; font-size: 39px; line-height: 1.18; font-weight: 560; max-width: 1100px; letter-spacing: -0.005em; }
.sub { padding: 10px 64px 0; font-size: 25px; line-height: 1.3; color: #4A535C; font-weight: 420; }
.tape { position: absolute; left: 0; right: 0; bottom: 0; padding: 0 64px 46px; }
.grid { display: grid; grid-template-columns: 196px 1fr; }
.labels { padding-top: 34px; }
.label { height: 38px; display: flex; align-items: center; font-size: 21px; color: #4A535C; font-weight: 450; }
.track { position: relative; }
.ruler { position: relative; height: 34px; font-size: 18px; color: #77818B; font-variant-numeric: tabular-nums; }
.ruler span { position: absolute; top: 4px; transform: translateX(-50%); }
.ruler span:first-child { transform: none; }
.lane { position: relative; height: 38px; border-top: 1px solid #D9DDE1; }
.lane:last-of-type { border-bottom: 1px solid #D9DDE1; }
.played { position: absolute; left: 0; top: 34px; bottom: 0; background: #F0F2F4; }
.tick { position: absolute; top: 8px; width: 4px; height: 22px; margin-left: -2px; background: #14181C; }
.tick.rage { width: 6px; margin-left: -3px; background: #C8281E; }
.tick.dead { width: 6px; margin-left: -3px; background: #A8590A; }
.tick.page { top: 15px; width: 8px; height: 8px; margin-left: -4px; background: #77818B; }
.tick.step { top: 11px; width: 16px; height: 16px; margin-left: -8px; transform: rotate(45deg); }
.playhead { position: absolute; top: 20px; bottom: 0; width: 2px; margin-left: -1px; background: #14181C; }
.playhead::before { content: ""; position: absolute; top: 0; left: -8px; width: 18px; height: 12px; background: #14181C; }
.flag { position: absolute; top: -62px; right: -9px; font-size: 34px; line-height: 1; font-weight: 700; font-stretch: 78%; font-variant-numeric: tabular-nums; white-space: nowrap; display: flex; align-items: baseline; gap: 14px; }
.flag span { color: #C8281E; font-weight: 600; font-size: 25px; font-stretch: 100%; }
.stem { position: absolute; top: -24px; left: 0; width: 2px; height: 46px; background: #14181C; }
</style></head><body>
<div class="top"><h1>replay-kit</h1><div class="install">npm install replay-kit</div></div>
<p class="line">Session replays and heatmaps in your own Postgres.</p>
<p class="sub">No third-party script. An MCP server lets your AI editor read the sessions.</p>
<div class="tape"><div class="grid">
  <div class="labels">${LANES.map(([, l]) => `<div class="label">${l}</div>`).join("")}</div>
  <div class="track">
    <div class="played" style="width:${head}%"></div>
    <div class="ruler">${ruler.map((t) => `<span style="left:${(t / secs) * 100}%">${fmt(t)}</span>`).join("")}</div>
    ${LANES.map(([k]) => `<div class="lane">${marks.filter((m) => m.lane === k).map((m) => `<i class="tick ${k}" style="left:${m.pct}%"></i>`).join("")}</div>`).join("")}
    <div class="playhead" style="left:${head}%"><div class="stem"></div><div class="flag"><span>rage click on “Apply code”</span>${fmt(((rage ? rage.pct : head) / 100) * secs)}</div></div>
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
