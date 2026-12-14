// Records the README clip from the running demo. Usage: node hero.mjs <outDir>
// One story: a visitor hammers "Apply code"; the tape shows the rage click; the heatmap shows where.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { serve, launch, UA_DESKTOP, sleep } from "./lib.mjs";

const out = process.argv[2]; const frames = path.join(out, "frames");
fs.rmSync(frames, { recursive: true, force: true }); fs.mkdirSync(frames, { recursive: true });
const W = 1280, H = 832, FF = process.env.FFMPEG_PATH || "ffmpeg";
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
  // Jump to just before the visitor reaches the promo box.
  const track = page.locator(".rk-tape-track");
  const box = await track.boundingBox();
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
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
  await sleep(500);
  await page.getByRole("button", { name: "Play" }).click();
  await page.mouse.move(W - 40, H - 20);
  await page.getByRole("button", { name: "Play" }).waitFor({ timeout: 20000 }); // playback finished
  await sleep(700);
  // Same page, as a heatmap.
  await page.mouse.move(268, 22, { steps: 14 }); await sleep(250);
  await page.getByRole("link", { name: "Heatmaps" }).click(); await sleep(900);
  await sleep(900);
  const stage = page.locator(".rk-heat-stage");
  const offset = () => stage.evaluate((el) => {
    const frame = el.querySelector("iframe");
    const btn = frame.contentDocument.querySelector('[data-track-id="apply-promo"]');
    const scale = frame.getBoundingClientRect().width / frame.offsetWidth;
    const btnY = frame.getBoundingClientRect().top + btn.getBoundingClientRect().top * scale;
    const box = el.getBoundingClientRect();
    return btnY - (box.top + box.height * 0.42);
  });
  const start = await stage.evaluate((el) => el.scrollTop);
  const delta = await offset();
  for (let i = 1; i <= 26; i++) {
    const e = 1 - Math.pow(1 - i / 26, 3);
    await stage.evaluate((el, y) => { el.scrollTop = y; }, start + delta * e); await sleep(42);
  }
  await sleep(2600);
  await cdp.send("Page.stopScreencast");
  await sleep(200);
  await ctx.close();
} finally {
  await browser.close(); server.close();
}
// Assemble with real frame timings.
let list = "";
for (let i = 0; i < shots.length; i++) {
  const d = i + 1 < shots.length ? Math.max(0.01, shots[i + 1].t - shots[i].t) : 0.6;
  list += `file '${shots[i].file}'\nduration ${d.toFixed(3)}\n`;
}
list += `file '${shots[shots.length - 1].file}'\n`;
fs.writeFileSync(path.join(out, "frames.txt"), list);
const total = shots[shots.length - 1].t - shots[0].t;
console.log("frames", shots.length, "seconds", total.toFixed(1));
execFileSync(FF, ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", path.join(out, "frames.txt"),
  "-vf", "fps=24,scale=2560:-2:flags=lanczos", "-pix_fmt", "yuv420p", "-crf", "21", "-movflags", "+faststart", path.join(out, "hero.mp4")]);
execFileSync(FF, ["-v", "error", "-y", "-i", path.join(out, "hero.mp4"),
  "-vf", "fps=12,scale=1200:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=160:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle",
  path.join(out, "hero.gif")]);
for (const f of ["hero.mp4", "hero.gif"]) console.log(f, (fs.statSync(path.join(out, f)).size / 1e6).toFixed(2), "MB");
