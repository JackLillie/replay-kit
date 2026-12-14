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
  lane: lane(m.kind), key: m.targetKey, sec: (new Date(m.createdAt).getTime() - start) / 1000,
  pct: Math.min(100, Math.max(0, ((new Date(m.createdAt).getTime() - start) / total) * 100)),
}));
const LANES = [["click", "Clicks"], ["rage", "Rage clicks"], ["dead", "Dead clicks"]];
const rage = marks.find((m) => m.lane === "rage");
const dead = marks.find((m) => m.lane === "dead");
const secs = Math.floor(total / 1000);
const fmt = (x) => `0:${String(Math.floor(x)).padStart(2, "0")}`;
const ruler = []; for (let t = 0; t <= secs; t += 5) ruler.push(t);
const font = fs.readFileSync(path.join(REPO, "demo/fonts/archivo-latin-variable.woff2")).toString("base64");

const { server, origin } = await serve();
const browser = await launch();
try {
  // 1. A real crop of the heatmap: the promo code and email fields, with the problem button between.
  //    The sample shop's own heading and price stay out, so nobody reads them as replay-kit's.
  const shotCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, userAgent: UA_DESKTOP });
  const shot = await shotCtx.newPage();
  await shot.goto(`${origin}/index.html?bare#heatmaps`); await shot.reload(); await sleep(2500);
  await shot.getByRole("button", { name: "Phone" }).click(); await sleep(2600);
  await toPromo(shot);
  const found = await shot.locator(".rk-heat-stage").evaluate((el, keys) => {
    const frame = el.querySelector("iframe");
    const doc = frame.contentDocument;
    const fr = frame.getBoundingClientRect();
    const scale = fr.width / frame.offsetWidth;
    const btn = doc.querySelector('[data-track-id="apply-promo"]');
    const code = doc.querySelector('[data-track-id="promo-input"]');
    const email = doc.querySelector('[data-track-id="email-input"]');
    const labelOf = (field) => doc.querySelector(`label[for="${field.id}"]`) ?? field;
    const top = labelOf(code).getBoundingClientRect().top - 12;
    // End under the button and the number beside it, above the next label's text.
    const bottom = btn.getBoundingClientRect().bottom + 24;
    // What the two problem elements are called on the page itself.
    const names = keys.map((k) => { try { return doc.querySelector(k)?.textContent.trim() || null; } catch { return null; } });
    // The same numbers the dashboard prints beside the page.
    const row = document.querySelector(".rk-pane-side .rk-table tbody tr");
    const cells = row ? [...row.querySelectorAll("td")].map((td) => td.textContent.trim()) : [];
    return { clip: { x: fr.left + 3, y: fr.top + top * scale, width: fr.width - 6, height: (bottom - top) * scale }, names, cells };
  }, [rage?.key ?? "", dead?.key ?? ""]);
  console.log("top row beside the heatmap:", JSON.stringify(found.cells));
  // The first row of the dashboard's "Most clicked" table, e.g. ["1apply-promo", "9 2 rage"].
  const m = /^(\d+)\s*(?:(\d+) rage)?/.exec(found.cells[1] ?? "");
  const rowId = (found.cells[0] ?? "").replace(/^\d+/, "");
  const clip = found.clip;
  const crop = (await shot.screenshot({ clip })).toString("base64");
  await shotCtx.close();
  const CROP_W = 430, CROP_H = Math.round((CROP_W * clip.height) / clip.width);
  const note = (m, name, what = "") => `${name ? `on ${what ? "the " : ""}“${name}”${what ? ` ${what}` : ""}, ` : ""}${fmt(m.sec)}`;

  // 2. The card.
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: "Archivo"; src: url(data:font/woff2;base64,${font}) format("woff2"); font-weight: 100 900; font-stretch: 62% 125%; }
* { box-sizing: border-box; margin: 0; }
body { width: 1280px; height: 640px; background: #E9ECEF; color: #14181C; font-family: "Archivo", sans-serif; overflow: hidden; position: relative; -webkit-font-smoothing: antialiased; }
.copy { position: absolute; left: 56px; top: 34px; width: 660px; }
h1 { font-size: 124px; line-height: 0.95; font-weight: 800; font-stretch: 70%; letter-spacing: -0.012em; }
.line { margin-top: 14px; font-size: 42px; line-height: 1.1; font-weight: 600; letter-spacing: -0.005em; }
.sub { margin-top: 12px; font-size: 30px; line-height: 1.22; color: #14181C; font-weight: 480; }
.side { position: absolute; right: 56px; top: 38px; width: ${CROP_W + 30}px; background: #fff; border: 1px solid #B9C0C7; padding: 8px 14px 10px; }
.side .what { height: 34px; display: flex; align-items: center; font-size: 22px; color: #4A535C; }
.crop { width: ${CROP_W}px; height: ${CROP_H}px; overflow: hidden; }
.crop img { display: block; width: ${CROP_W}px; height: ${CROP_H}px; }
.top1 { display: flex; align-items: center; gap: 12px; margin-top: 6px; padding-top: 9px; border-top: 2px solid #D9DDE1; font-size: 23px; font-weight: 480; }
.top1 b { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; background: #14181C; color: #fff; font-size: 17px; font-weight: 640; }
.top1 .n { margin-left: auto; font-variant-numeric: tabular-nums; }
.top1 .n i { font-style: normal; color: #C8281E; }
.tape { position: absolute; left: 56px; right: 56px; bottom: 40px; background: #fff; border: 1px solid #B9C0C7; padding: 12px 28px 16px 24px; }
.grid { display: grid; grid-template-columns: 200px 1fr; }
.labels { padding-top: 0; }
.labels .what { height: 38px; display: flex; align-items: flex-start; padding-top: 5px; font-size: 22px; color: #4A535C; white-space: nowrap; }
.label { height: 46px; display: flex; align-items: center; font-size: 28px; font-weight: 480; }
.track { position: relative; }
.ruler { position: relative; height: 38px; font-size: 21px; color: #77818B; font-variant-numeric: tabular-nums; }
.ruler span { position: absolute; top: 6px; transform: translateX(-50%); }
.ruler span:first-child { transform: none; }
.ruler span.end { left: auto; right: 0; transform: none; }
.lane { position: relative; height: 46px; border-top: 2px solid #D9DDE1; }
.lane:last-of-type { border-bottom: 2px solid #D9DDE1; }
.tick { position: absolute; top: 9px; width: 6px; height: 28px; margin-left: -3px; background: #14181C; }
.tick.rage { width: 15px; margin-left: -7px; background: #C8281E; }
.tick.dead { width: 13px; margin-left: -6px; background: #C9770A; }
.note { position: absolute; top: 0; height: 46px; display: flex; align-items: center; font-size: 24px; font-weight: 560; white-space: nowrap; font-variant-numeric: tabular-nums; }
.note.rage { color: #C8281E; }
.note.dead { color: #9A5208; }
</style></head><body>
<div class="copy">
  <h1>replay-kit</h1>
  <p class="line">Session replays and heatmaps<br>in your own Postgres.</p>
  <p class="sub">No third-party script.<br>Your AI editor reads the visits over MCP.</p>
</div>
<div class="side">
  <div class="what">Heatmap, phone visitors</div>
  <div class="crop"><img src="data:image/png;base64,${crop}" alt=""></div>
  ${m ? `<div class="top1"><b>1</b><span>${rowId}</span><span class="n">${m[1]} clicks${m[2] ? `, <i>${m[2]} rage</i>` : ""}</span></div>` : ""}
</div>
<div class="tape"><div class="grid">
  <div class="labels"><div class="what">One recorded visit</div>${LANES.map(([, l]) => `<div class="label">${l}</div>`).join("")}</div>
  <div class="track">
    <div class="ruler">${ruler.filter((t) => (t * 1000) / total < 0.93).map((t) => `<span style="left:${((t * 1000) / total) * 100}%">${fmt(t)}</span>`).join("")}<span class="end">${fmt(total / 1000)}</span></div>
    ${LANES.map(([k]) => `<div class="lane">${marks.filter((m) => m.lane === k).map((m) => `<i class="tick ${k}" style="left:${m.pct}%"></i>`).join("")}${
      k === "rage" && rage ? `<span class="note rage" style="right:calc(${100 - rage.pct}% + 22px)">${note(rage, found.names[0])}</span>` : ""}${
      k === "dead" && dead ? `<span class="note dead" style="left:calc(${dead.pct}% + 22px)">${note(dead, found.names[1], "tag")}</span>` : ""}</div>`).join("")}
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
