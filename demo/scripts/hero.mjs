// Records the README clip from the running demo. Usage: node demo/scripts/hero.mjs <outDir>
// One story in three beats: a visitor hammers "Apply code"; the heatmap shows where;
// the MCP server tells an AI editor the same thing in words.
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
body { width: ${W}px; height: ${H}px; background: #fff; color: #14181C; font-family: "Archivo", sans-serif; border: 1px solid #C8CED4; padding: 40px 88px; -webkit-font-smoothing: antialiased; }
h1 { font-size: 50px; line-height: 1.04; font-weight: 750; font-stretch: 76%; }
.call { margin-top: 16px; padding-bottom: 14px; border-bottom: 1px solid #14181C; font: 21px/1.4 ui-monospace, Menlo, monospace; color: #4A535C; }
.say { margin-top: 16px; font-size: 24px; line-height: 1.4; max-width: 46em; }
table { margin-top: 16px; width: 100%; border-collapse: collapse; font: 21px/1.3 ui-monospace, Menlo, monospace; }
td { padding: 5px 34px 5px 0; border-bottom: 1px solid #D9DDE1; white-space: nowrap; }
td:last-child { width: 100%; }
.k { color: #77818B; } .r { color: #C8281E; font-weight: 600; } .d { color: #A8590A; font-weight: 600; }
</style></head><body>
<h1>Your AI editor can read the same visit.</h1>
<p class="call">MCP tools/call inspect_replay returned:</p>
<p class="say">${esc(answer.narrative)}</p>
<table>${shown.map((t) => `<tr><td class="k">${esc(t.at)}</td><td class="${t.kind === "rage_click" ? "r" : t.kind === "dead_click" ? "d" : ""}">${esc(t.kind)}</td><td>${esc(t.detail)}</td></tr>`).join("")}</table>
</body></html>`;

const { server, origin } = await serve();
const browser = await launch();
const shots = [];
try {
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2, userAgent: UA_DESKTOP });
  const page = await ctx.newPage();
  await page.goto(`${origin}/index.html?bare#replays`);
  await page.getByRole("button", { name: "Pause" }).waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: "Pause" }).click();
  await page.getByRole("button", { name: "1×" }).click();
  // Open a moment before the rage click: the code is typed, the error is showing and the
  // pointer is on "Apply code", so the first frame (the README's poster) is the story.
  const track = page.locator(".rk-tape-track");
  const box = await track.boundingBox();
  const rageBox = await page.locator(".rk-tick-rage").first().boundingBox();
  const lead = (230 / (await page.locator(".rk-timecode").evaluate((el) => {
    const [m, sec] = el.textContent.split("/")[1].trim().split(":").map(Number);
    return (m * 60 + sec) * 1000;
  }))) * box.width;
  await page.mouse.click(rageBox.x + rageBox.width / 2 - lead, box.y + box.height * 0.5);
  await page.mouse.move(W - 40, H - 20); await sleep(500);
  const cdp = await ctx.newCDPSession(page);
  let n = 0;
  cdp.on("Page.screencastFrame", async (f) => {
    const file = path.join(frames, `f${String(n++).padStart(5, "0")}.jpg`);
    fs.writeFileSync(file, Buffer.from(f.data, "base64"));
    shots.push({ file, t: f.metadata.timestamp });
    try { await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }); } catch {}
  });
  // Start playing before the camera rolls, so the button reads "Pause" from the first frame.
  await page.getByRole("button", { name: "Play" }).click();
  await page.mouse.move(W - 40, H - 20);
  await page.getByRole("button", { name: "Pause" }).waitFor({ timeout: 5000 });

  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: W * 2, maxHeight: H * 2, everyNthFrame: 1 });
  await page.getByRole("button", { name: "Play" }).waitFor({ timeout: 25000 }); // playback finished
  await sleep(500);
  // The same page as a heatmap.
  await page.mouse.move(270, 22, { steps: 14 }); await sleep(200);
  await page.getByRole("link", { name: "Heatmaps" }).click();
  await sleep(2400);
  await toPromo(page, true);
  await sleep(2200);
  // What the MCP server says about that visit (its real answer).
  await page.setContent(card); await page.evaluate(() => document.fonts.ready);
  await sleep(1600);
  await cdp.send("Page.stopScreencast");
  await sleep(200);
  await ctx.close();
} finally {
  await browser.close(); server.close();
}
let list = "";
for (let i = 0; i < shots.length; i++) {
  const d = i + 1 < shots.length ? Math.max(0.01, shots[i + 1].t - shots[i].t) : 2.2;
  list += `file '${shots[i].file}'\nduration ${d.toFixed(3)}\n`;
}
list += `file '${shots[shots.length - 1].file}'\n`;
fs.writeFileSync(path.join(out, "frames.txt"), list);
console.log("frames", shots.length, "seconds", (shots[shots.length - 1].t - shots[0].t + 2.2).toFixed(1));
execFileSync(FF, ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", path.join(out, "frames.txt"),
  "-vf", "fps=24,scale=2560:-2:flags=lanczos", "-pix_fmt", "yuv420p", "-crf", "21", "-movflags", "+faststart", path.join(out, "hero.mp4")]);
execFileSync(FF, ["-v", "error", "-y", "-i", path.join(out, "hero.mp4"),
  "-vf", "fps=12,scale=1200:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=160:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle",
  path.join(out, "hero.gif")]);
fs.rmSync(frames, { recursive: true, force: true }); fs.rmSync(path.join(out, "frames.txt"));
for (const f of ["hero.mp4", "hero.gif"]) console.log(f, (fs.statSync(path.join(out, f)).size / 1e6).toFixed(2), "MB");
