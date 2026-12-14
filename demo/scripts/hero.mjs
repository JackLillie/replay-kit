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
const rage = answer.timeline.filter((t) => t.kind === "rage_click" || t.kind === "dead_click");
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const font = fs.readFileSync(path.join(REPO, "demo/fonts/archivo-latin-variable.woff2")).toString("base64");
const card = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: "Archivo"; src: url(data:font/woff2;base64,${font}) format("woff2"); font-weight: 100 900; font-stretch: 62% 125%; }
* { box-sizing: border-box; margin: 0; }
body { width: ${W}px; height: ${H}px; background: #fff; color: #14181C; font-family: "Archivo", sans-serif; border: 1px solid #C8CED4; padding: 84px 96px; -webkit-font-smoothing: antialiased; }
h1 { font-size: 54px; line-height: 1.05; font-weight: 750; font-stretch: 76%; max-width: 20ch; }
p { margin-top: 18px; font-size: 24px; color: #4A535C; }
pre { margin-top: 40px; padding-top: 28px; border-top: 1px solid #14181C; font: 22px/1.5 ui-monospace, Menlo, monospace; white-space: pre-wrap; }
.k { color: #77818B; } .r { color: #C8281E; } .d { color: #A8590A; }
</style></head><body>
<h1>Your AI editor can read the same visit.</h1>
<p>The built-in MCP server answered <code>inspect_replay</code> with:</p>
<pre>${esc(answer.narrative)}

${rage.map((t) => `<span class="k">${esc(t.at)}</span>  <span class="${t.kind === "rage_click" ? "r" : "d"}">${esc(t.kind)}</span>  ${esc(t.detail)}`).join("\n")}</pre>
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
  // Start just before the visitor reaches the promo box.
  const track = page.locator(".rk-tape-track");
  const box = await track.boundingBox();
  await page.mouse.click(box.x + box.width * 0.56, box.y + box.height * 0.5);
  await page.mouse.move(W - 40, H - 20); await sleep(500);

  const cdp = await ctx.newCDPSession(page);
  let n = 0;
  cdp.on("Page.screencastFrame", async (f) => {
    const file = path.join(frames, `f${String(n++).padStart(5, "0")}.jpg`);
    fs.writeFileSync(file, Buffer.from(f.data, "base64"));
    shots.push({ file, t: f.metadata.timestamp });
    try { await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }); } catch {}
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: W * 2, maxHeight: H * 2, everyNthFrame: 1 });
  await sleep(400);
  await page.getByRole("button", { name: "Play" }).click();
  await page.mouse.move(W - 40, H - 20);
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
  await sleep(3400);
  await cdp.send("Page.stopScreencast");
  await sleep(200);
  await ctx.close();
} finally {
  await browser.close(); server.close();
}
let list = "";
for (let i = 0; i < shots.length; i++) {
  const d = i + 1 < shots.length ? Math.max(0.01, shots[i + 1].t - shots[i].t) : 3.2;
  list += `file '${shots[i].file}'\nduration ${d.toFixed(3)}\n`;
}
list += `file '${shots[shots.length - 1].file}'\n`;
fs.writeFileSync(path.join(out, "frames.txt"), list);
console.log("frames", shots.length, "seconds", (shots[shots.length - 1].t - shots[0].t + 3.2).toFixed(1));
execFileSync(FF, ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", path.join(out, "frames.txt"),
  "-vf", "fps=24,scale=2560:-2:flags=lanczos", "-pix_fmt", "yuv420p", "-crf", "21", "-movflags", "+faststart", path.join(out, "hero.mp4")]);
execFileSync(FF, ["-v", "error", "-y", "-i", path.join(out, "hero.mp4"),
  "-vf", "fps=12,scale=1200:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=160:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle",
  path.join(out, "hero.gif")]);
fs.rmSync(frames, { recursive: true, force: true }); fs.rmSync(path.join(out, "frames.txt"));
for (const f of ["hero.mp4", "hero.gif"]) console.log(f, (fs.statSync(path.join(out, f)).size / 1e6).toFixed(2), "MB");
