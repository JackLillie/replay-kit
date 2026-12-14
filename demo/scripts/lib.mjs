// Shared helpers for the capture scripts: a static server for demo/dist and a headless Chromium.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { chromium } from "playwright-core";

export const REPO = path.resolve(import.meta.dirname, "..", "..");
export const DIST = path.join(REPO, "demo", "dist");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json", ".woff2": "font/woff2", ".css": "text/css", ".png": "image/png" };

export function serve(dir = DIST, overrides = {}) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://x");
      let rel = decodeURIComponent(url.pathname);
      if (rel.endsWith("/")) rel += "index.html";
      if (overrides[rel] !== undefined) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(overrides[rel]);
      }
      const file = path.join(dir, rel);
      if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404); return res.end("not found");
      }
      res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}` }));
  });
}

// Uses the Chromium that `npx playwright install chromium-headless-shell` downloads.
export function findChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const base = process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Caches", "ms-playwright")
    : path.join(os.homedir(), ".cache", "ms-playwright");
  const dirs = fs.readdirSync(base).filter((d) => d.startsWith("chromium_headless_shell-")).sort();
  const dir = path.join(base, dirs[dirs.length - 1]);
  const sub = fs.readdirSync(dir).find((d) => d.startsWith("chrome-headless-shell"));
  return path.join(dir, sub, process.platform === "win32" ? "chrome-headless-shell.exe" : "chrome-headless-shell");
}

export async function launch() {
  return chromium.launch({
    executablePath: findChromium(),
    headless: true,
    args: ["--disable-blink-features=AutomationControlled", "--force-color-profile=srgb"],
  });
}

export const UA_DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
export const UA_PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Headless Chromium advertises "HeadlessChrome" in its client-hint brands, and replay-kit
// rightly drops those visits. For recording demo data, present as an ordinary browser.
export async function ordinaryBrowser(ctx, page, { ua, mobile = false }) {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Emulation.setUserAgentOverride", {
    userAgent: ua,
    userAgentMetadata: {
      brands: [{ brand: "Chromium", version: "131" }, { brand: "Google Chrome", version: "131" }, { brand: "Not_A Brand", version: "24" }],
      fullVersion: "131.0.0.0", platform: mobile ? "iOS" : "macOS", platformVersion: mobile ? "18.1.0" : "14.6.0",
      architecture: mobile ? "" : "arm", model: mobile ? "iPhone" : "", mobile,
    },
  });
  return cdp;
}
