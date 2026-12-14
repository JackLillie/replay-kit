// Records the README clip from the running demo. Usage: node demo/scripts/hero.mjs <outDir>
// One story in four shots:
//  1. the replay screen: a visitor clicks a tag that does nothing (the whole screen, so the
//     first frame reads as the tool), then close on the player while they type a promo code
//     and hammer "Apply code" (double speed, then normal speed for the hammering);
//  2. the whole replay screen again, paused on the rage click, with its timeline and event log;
//  3. the same page as a heatmap;
//  4. what the MCP server says about that visit.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { serve, launch, toPromo, REPO, UA_DESKTOP, sleep } from "./lib.mjs";
import { inspectSeedVisit } from "./mcp-sample.mjs";

const out = process.argv[2]; const frames = path.join(out, "frames");
fs.rmSync(frames, { recursive: true, force: true }); fs.mkdirSync(frames, { recursive: true });
const W = 1280, H = 832, FF = process.env.FFMPEG_PATH || "ffmpeg";

const answer = await inspectSeedVisit(0);
// Every click and funnel step in the answer, so the rows add up to the count in the sentence above them.
const shown = answer.timeline.filter((t) => ["click", "rage_click", "dead_click", "milestone"].includes(t.kind));
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const font = fs.readFileSync(path.join(REPO, "demo/fonts/archivo-latin-variable.woff2")).toString("base64");
const card = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: "Archivo"; src: url(data:font/woff2;base64,${font}) format("woff2"); font-weight: 100 900; font-stretch: 62% 125%; }
* { box-sizing: border-box; margin: 0; }
body { width: ${W}px; height: ${H}px; background: #E2E6EA; color: #14181C; font-family: "Archivo", sans-serif; padding: 10px; -webkit-font-smoothing: antialiased; }
main { height: 100%; background: #fff; border: 1px solid #B9C0C7; padding: 44px 56px; display: grid; grid-template-columns: 330px minmax(0, 1fr); column-gap: 52px; align-content: center; }
h1 { font-size: 56px; line-height: 1.02; font-weight: 750; font-stretch: 76%; }
.call { margin-top: 22px; padding-top: 16px; border-top: 1px solid #14181C; font: 20px/1.45 ui-monospace, Menlo, monospace; color: #4A535C; }
.say { font-size: 23px; line-height: 1.4; }
table { margin-top: 16px; width: 100%; border-collapse: collapse; font: 21px/1.3 ui-monospace, Menlo, monospace; }
td { padding: 5px 34px 5px 0; border-bottom: 1px solid #D9DDE1; white-space: nowrap; }
td:last-child { width: 100%; }
.k { color: #77818B; } .r { color: #C8281E; font-weight: 600; } .d { color: #A8590A; font-weight: 600; }
</style></head><body><main>
<div>
<h1>Your AI editor can read the same visit.</h1>
<p class="call">MCP tools/call<br>inspect_replay<br>returned:</p>
</div>
<div>
<p class="say">${esc(answer.narrative)}</p>
<table>${shown.map((t) => `<tr><td class="k">${esc(t.at)}</td><td class="${t.kind === "rage_click" ? "r" : t.kind === "dead_click" ? "d" : ""}">${esc(t.kind)}</td><td>${esc(t.detail)}</td></tr>`).join("")}</table>
</div>
</main></body></html>`;

const { server, origin } = await serve();
const browser = await launch();
// Every frame of the clip: { file, wall (ms), close? }. Shot 1 is screenshots at 2x of one part
// of the screen (the screen recorder only delivers 1x frames); the rest is the screen recorder.
const shots = [];
const cuts = []; // [fromMs, toMs] spans of wall time whose frames are left out
let n = 0;
let closeBox = null; // the part of the screen shot 1 shows, in CSS px
const nextFile = () => path.join(frames, `f${String(n++).padStart(5, "0")}.jpg`);
const timecode = (page) => page.locator(".rk-timecode").evaluate((el) => el.textContent.trim());
try {
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2, userAgent: UA_DESKTOP });
  const page = await ctx.newPage();
  await page.goto(`${origin}/index.html?bare#replays`);
  await page.getByRole("button", { name: "Pause" }).waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: "Pause" }).click();
  await page.getByRole("button", { name: "2×" }).click();
  // Open a moment before the dead click, at double speed, so the whole story fits: the tag
  // that does nothing, the plan, the masked code, then the hammering on "Apply code".
  const track = page.locator(".rk-tape-track");
  const box = await track.boundingBox();
  const deadBox = await page.locator(".rk-tick-dead").first().boundingBox();
  const totalMs = await page.locator(".rk-timecode").evaluate((el) => {
    const [m, sec] = el.textContent.split("/")[1].trim().split(":").map(Number);
    return (m * 60 + sec) * 1000;
  });
  await page.mouse.click(deadBox.x + deadBox.width / 2 - (1300 / totalMs) * box.width, box.y + box.height * 0.5);
  await page.mouse.move(W - 40, H - 20); await sleep(500);

  // Shot 1, close part: the player alone, with its address bar, the recorded page and the transport bar.
  const close = await page.evaluate(() => {
    const top = document.querySelector(".rk-deck-bar").getBoundingClientRect();
    const bar = document.querySelector(".rk-transport").getBoundingClientRect();
    return { x: Math.round(top.left), y: Math.round(top.top), width: Math.round(top.width), height: Math.round(bar.bottom - top.top) };
  });
  closeBox = close;
  const cdp = await ctx.newCDPSession(page);
  cdp.on("Page.screencastFrame", async (f) => {
    const file = nextFile();
    fs.writeFileSync(file, Buffer.from(f.data, "base64"));
    shots.push({ file, wall: Date.now() });
    try { await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }); } catch {}
  });
  const startCamera = () => cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
  // Shot 1 opens on the whole screen for a second: the dead click lands, its row lights up in the log.
  await page.getByRole("button", { name: "Play" }).click();
  await page.mouse.move(W - 40, H - 20);
  await page.getByRole("button", { name: "Pause" }).waitFor({ timeout: 5000 });
  await startCamera();
  await page.waitForFunction(() => /Dead click/.test(document.querySelector(".rk-log tr.rk-current")?.textContent ?? ""), null, { timeout: 8000, polling: 40 });
  await sleep(450);
  await cdp.send("Page.stopScreencast");
  let slowed = false, endAt = 0;
  for (;;) {
    const file = nextFile();
    const wall = Date.now();
    fs.writeFileSync(file, await page.screenshot({ clip: close, type: "jpeg", quality: 92 }));
    shots.push({ file, wall, close: true });
    const tc = await timecode(page);
    if (!slowed && /^0:1\d/.test(tc)) {
      // Normal speed for the hammering itself.
      await page.getByRole("button", { name: "1×" }).click();
      await page.mouse.move(W - 40, H - 20);
      slowed = true;
    }
    // The visitor's last move is to the email field; the close shot ends there.
    if (slowed && !endAt && /^0:12/.test(tc)) endAt = Date.now() + 650;
    if (endAt && Date.now() >= endAt) break;
    if (Date.now() - shots[0].wall > 30000) throw new Error("close shot ran too long");
  }

  // Shot 2: cut to the whole screen, paused on the rage click.
  let cutFrom = Date.now();
  await startCamera();
  await page.getByRole("button", { name: "Pause" }).click();
  const rageRow = page.locator(".rk-log tbody tr", { hasText: "Rage click" }).first();
  await rageRow.scrollIntoViewIfNeeded();
  await rageRow.click();
  await page.mouse.move(W - 40, H - 20);
  await sleep(450);
  cuts.push([cutFrom, Date.now()]);
  await sleep(2200);

  // Shot 3: the same page as a heatmap. The frames while its page preview loads are dropped.
  cutFrom = Date.now();
  await page.getByRole("link", { name: "Heatmaps" }).click();
  await page.mouse.move(W - 40, H - 20);
  await page.waitForFunction(() => {
    const c = document.querySelector(".rk-heat-canvas");
    if (!c || !c.width || !c.height) return false;
    const d = c.getContext("2d").getImageData(0, 0, c.width, Math.min(c.height, 1400)).data;
    for (let i = 3; i < d.length; i += 4 * 37) if (d[i] > 0) return true;
    return false;
  }, null, { timeout: 15000, polling: 100 });
  await sleep(350);
  cuts.push([cutFrom, Date.now()]);
  await sleep(900);
  await toPromo(page, true);
  await sleep(1600);

  // Shot 4: what the MCP server says about that visit (its real answer).
  await page.setContent(card); await page.evaluate(() => document.fonts.ready);
  await sleep(1500);
  await cdp.send("Page.stopScreencast");
  await sleep(200);
  await ctx.close();
} finally {
  await browser.close(); server.close();
}

// Frames inside a cut are left out, except the last one: that is the settled screen the cut lands on.
const cutOf = (s) => (s.close ? -1 : cuts.findIndex(([a, b]) => s.wall > a && s.wall < b));
const lastInCut = cuts.map((_, c) => shots.filter((s) => cutOf(s) === c).pop());
const kept = shots.filter((s) => cutOf(s) === -1 || lastInCut.includes(s));

// Bring the close shot's 2x frames down to the clip's size in one pass: the player as a
// bordered panel on the same flat mat the other shots sit on.
const closeShots = kept.filter((s) => s.close);
if (closeShots.length) {
  const src = path.join(out, "close-src"), dst = path.join(out, "close");
  for (const d of [src, dst]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); }
  closeShots.forEach((s, i) => fs.copyFileSync(s.file, path.join(src, `c${String(i).padStart(5, "0")}.jpg`)));
  const fit = Math.min((W - 20) / closeBox.width, (H - 20) / closeBox.height);
  const sw = Math.round((closeBox.width * fit) / 2) * 2, sh = Math.round((closeBox.height * fit) / 2) * 2;
  execFileSync(FF, ["-v", "error", "-y", "-start_number", "0", "-i", path.join(src, "c%05d.jpg"),
    "-vf", `scale=${sw}:${sh}:flags=lanczos,drawbox=x=0:y=0:w=iw:h=ih:color=0xB9C0C7:t=1,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=0xE2E6EA`,
    "-q:v", "2", "-start_number", "0", path.join(dst, "c%05d.jpg")]);
  closeShots.forEach((s, i) => { s.file = path.join(dst, `c${String(i).padStart(5, "0")}.jpg`); });
  fs.rmSync(src, { recursive: true, force: true });
}

let list = "";
for (let i = 0; i < kept.length; i++) {
  let d = 2.0;
  if (i + 1 < kept.length) {
    // A frame that runs into a cut is shown until the cut starts, not until the next kept frame.
    const cut = cuts.find(([a]) => kept[i].wall <= a && kept[i + 1].wall > a);
    d = cut ? Math.max(0.05, (cut[0] - kept[i].wall) / 1000) : Math.max(0.01, (kept[i + 1].wall - kept[i].wall) / 1000);
  }
  list += `file '${kept[i].file}'\nduration ${d.toFixed(3)}\n`;
}
list += `file '${kept[kept.length - 1].file}'\n`;
fs.writeFileSync(path.join(out, "frames.txt"), list);
console.log("frames", shots.length, "kept", kept.length, "close", closeShots.length);
execFileSync(FF, ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", path.join(out, "frames.txt"),
  "-vf", `fps=24,scale=${W}:${H}:flags=lanczos`, "-pix_fmt", "yuv420p", "-crf", "20", "-movflags", "+faststart", path.join(out, "hero.mp4")]);
execFileSync(FF, ["-v", "error", "-y", "-i", path.join(out, "hero.mp4"),
  "-vf", "fps=12,scale=1200:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=160:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle",
  path.join(out, "hero.gif")]);
for (const d of [frames, path.join(out, "close")]) fs.rmSync(d, { recursive: true, force: true });
fs.rmSync(path.join(out, "frames.txt"));
for (const f of ["hero.mp4", "hero.gif"]) console.log(f, (fs.statSync(path.join(out, f)).size / 1e6).toFixed(2), "MB");
