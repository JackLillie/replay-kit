import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const DEMO_DIR = path.resolve(import.meta.dirname);
const DIST_DIR = path.join(DEMO_DIR, "dist");
const ASSETS_DIR = path.join(DIST_DIR, "assets");
const SEED_PATH = path.join(DEMO_DIR, "seed", "seed-sessions.json");

fs.rmSync(DIST_DIR, { recursive: true, force: true });
fs.mkdirSync(ASSETS_DIR, { recursive: true });

await build({
  entryPoints: {
    app: path.join(DEMO_DIR, "src", "app.tsx"),
    sandbox: path.join(DEMO_DIR, "src", "sandbox.tsx"),
  },
  outdir: ASSETS_DIR,
  bundle: true,
  splitting: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  jsx: "automatic",
  minify: true,
  sourcemap: false,
  define: {
    "process.env.NODE_ENV": '"production"',
  },
  logLevel: "info",
});

const INDEX_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>replay-kit demo: record a page, replay it, see the heatmap</title>
    <style>
      @font-face {
        font-family: "Archivo";
        src: url("./fonts/archivo-latin-variable.woff2") format("woff2");
        font-weight: 100 900;
        font-stretch: 62% 125%;
        font-display: swap;
      }
      *, *::before, *::after { box-sizing: border-box; }
      html, body, #demo-root { margin: 0; padding: 0; height: 100%; }
      body {
        background: #FFFFFF;
        color: #14181C;
        font-family: "Archivo", system-ui, -apple-system, "Segoe UI", sans-serif;
        font-size: 14px;
        line-height: 1.45;
        -webkit-font-smoothing: antialiased;
      }
      .demo-shell { display: flex; flex-direction: column; height: 100%; }
      .demo-bar {
        display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
        gap: 6px 24px; padding: 8px 16px; background: #14181C; color: #FFFFFF; flex-shrink: 0;
      }
      .demo-bar[hidden] { display: none; }
      /* Capture mode (?bare): the dashboard alone on a flat mat, so it stands off a white page. */
      .demo-bare { padding: 10px; background: #E2E6EA; }
      .demo-bare .demo-dash { border: 1px solid #B9C0C7; background: #FFFFFF; }
      @media (max-width: 900px) { .demo-bare { padding: 0; } .demo-bare .demo-dash { border: 0; } }
      .demo-id { display: flex; align-items: baseline; gap: 10px; }
      .demo-wordmark { font-size: 19px; font-weight: 750; font-stretch: 78%; letter-spacing: 0.005em; }
      .demo-kind { color: #B9C0C7; font-size: 13px; }
      .demo-steps { display: flex; flex-wrap: wrap; gap: 4px; margin: 0; padding: 0; list-style: none; }
      .demo-step {
        appearance: none; border: 1px solid #5B646E; background: transparent; color: #FFFFFF;
        font: inherit; font-size: 13px; font-weight: 500; padding: 6px 12px; border-radius: 3px; cursor: pointer;
      }
      .demo-step:hover { border-color: #FFFFFF; }
      .demo-step[aria-current="step"] { background: #FFFFFF; border-color: #FFFFFF; color: #14181C; font-weight: 650; }
      .demo-step:focus-visible, .demo-reset:focus-visible { outline: 2px solid #FFFFFF; outline-offset: 2px; }
      .demo-meta { display: flex; align-items: center; gap: 14px; font-size: 13px; color: #B9C0C7; }
      .demo-reset {
        appearance: none; border: 0; background: transparent; color: #FFFFFF; font: inherit; font-size: 13px;
        text-decoration: underline; text-underline-offset: 2px; cursor: pointer; padding: 0;
      }
      .demo-site { flex: 1; display: flex; flex-direction: column; min-height: 0; }
      .demo-brief {
        padding: 8px 16px; border-bottom: 1px solid #D9DDE1; background: #FFFFFF;
      }
      .demo-brief p { margin: 0; max-width: 110ch; color: #4A535C; }
      .demo-brief strong { color: #14181C; font-weight: 650; }
      .demo-site-frame { flex: 1; width: 100%; min-height: 520px; border: 0; background: #FFFFFF; }
      .demo-dash { flex: 1; display: flex; flex-direction: column; min-height: 0; }
      .demo-dash .rk-root { --rk-height: 100%; flex: 1; min-height: 0; }
      @media (max-width: 900px) {
        html, body, #demo-root, .demo-shell { height: auto; min-height: 100%; }
        .demo-dash .rk-root { --rk-height: auto; }
        .demo-site-frame { min-height: 72vh; }
        .demo-meta { width: 100%; justify-content: space-between; }
        .demo-bar { padding: 8px 12px; }
        .demo-brief { padding: 8px 12px; font-size: 13px; }
      }
    </style>
  </head>
  <body>
    <div id="demo-root"></div>
    <script type="module" src="./assets/app.js"></script>
  </body>
</html>
`;

const SANDBOX_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Cairn Topo: offline topographic maps</title>
    <style>
      *, *::before, *::after { box-sizing: border-box; }
      html, body {
        margin: 0; padding: 0; background: #FFFFFF; color: #1B1D1A;
        font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
        font-size: 16px; line-height: 1.55; -webkit-font-smoothing: antialiased;
      }
      a { color: inherit; }
      .ct-serif { font-family: "Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif; }
      .ct-wrap { max-width: 860px; margin: 0 auto; padding: 0 24px; }
      .ct-header { background: #F3F6F3; }
      .ct-header-row { height: 56px; display: flex; align-items: center; justify-content: space-between; gap: 16px; }
      .ct-brand { text-decoration: none; font-weight: 700; font-size: 19px; letter-spacing: 0.01em; color: #1F4D3A; }
      .ct-nav { display: flex; align-items: center; gap: 22px; font-size: 15px; }
      .ct-nav a { text-decoration: none; color: #4B4F48; }
      .ct-nav a:hover { color: #1B1D1A; text-decoration: underline; }
      .ct-map { position: relative; display: block; width: 100%; height: 250px; background: #FFFFFF; border-top: 1px solid #1B1D1A; border-bottom: 1px solid #1B1D1A; }
      .ct-map svg { display: block; width: 100%; height: 100%; }
      .ct-map-scale { position: absolute; left: 50%; bottom: 10px; transform: translateX(-50%); display: flex; align-items: center; gap: 7px; padding: 4px 8px; background: #FFFFFF; font-size: 11px; line-height: 1; color: #1B1D1A; white-space: nowrap; }
      .ct-map-bar { display: inline-flex; width: 96px; height: 6px; border: 1px solid #1B1D1A; }
      .ct-map-bar i { flex: 1; }
      .ct-map-bar i:first-child { background: #1B1D1A; }
      .ct-main { padding-bottom: 72px; }
      .ct-hero { padding: 36px 0 44px; }
      .ct-hero h1 { margin: 0 0 12px; font-size: clamp(30px, 5vw, 44px); line-height: 1.1; font-weight: 700; letter-spacing: -0.01em; max-width: 17ch; }
      .ct-lead { margin: 0 0 24px; font-size: 18px; color: #4B4F48; max-width: 52ch; }
      .ct-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 22px; }
      .ct-btn {
        display: inline-flex; align-items: center; justify-content: center; border-radius: 2px;
        padding: 11px 20px; font: inherit; font-size: 15px; font-weight: 600; text-decoration: none; cursor: pointer;
        border: 1px solid #1B1D1A;
      }
      .ct-btn-primary { background: #1F4D3A; border-color: #1F4D3A; color: #FFFFFF; }
      .ct-btn-primary:hover { background: #173C2D; }
      .ct-btn-secondary { background: #FFFFFF; color: #1B1D1A; }
      .ct-btn-secondary:hover { background: #F2F3F1; }
      .ct-textlink { font-size: 15px; text-underline-offset: 3px; color: #1F4D3A; }
      .ct-section { padding: 40px 0; border-top: 1px solid #C9CCC6; }
      .ct-section h2 { margin: 0 0 6px; font-size: 26px; line-height: 1.2; font-weight: 700; }
      .ct-section-head { margin-bottom: 20px; }
      .ct-section-head p { margin: 0; color: #4B4F48; max-width: 60ch; }
      .ct-table { width: 100%; border-collapse: collapse; font-size: 15px; font-variant-numeric: tabular-nums; }
      .ct-table th, .ct-table td { padding: 11px 12px 11px 0; text-align: left; border-bottom: 1px solid #DCDFDA; }
      .ct-table th { font-weight: 600; font-size: 13px; color: #4B4F48; border-bottom-color: #1B1D1A; }
      .ct-strong { font-weight: 600; }
      .ct-tag { display: inline-block; padding: 1px 7px; border: 1px solid #8C8F86; border-radius: 2px; font-size: 13px; color: #33362F; }
      .ct-plan-head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 16px; }
      .ct-billing-group { display: inline-flex; gap: 18px; border: 0; padding: 0; margin: 0; font-size: 15px; }
      .ct-radio-opt { display: inline-flex; align-items: center; gap: 7px; cursor: pointer; }
      .ct-radio-opt input, .ct-plan-row input { accent-color: #1F4D3A; width: 16px; height: 16px; margin: 0; }
      .ct-plan-list { border: 0; padding: 0; margin: 0; border-top: 1px solid #1B1D1A; }
      .ct-plan-row {
        display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 16px;
        padding: 16px 12px; border-bottom: 1px solid #DCDFDA; cursor: pointer;
      }
      .ct-plan-row-active { background: #E7EFEA; }
      .ct-plan-title { font-weight: 700; font-size: 17px; }
      .ct-plan-desc { font-size: 15px; color: #4B4F48; }
      .ct-plan-meta { text-align: right; }
      .ct-plan-price { font-weight: 700; font-size: 19px; font-variant-numeric: tabular-nums; }
      .ct-plan-limit { font-size: 13px; color: #4B4F48; }
      .ct-form { max-width: 520px; display: flex; flex-direction: column; gap: 20px; }
      .ct-field { display: flex; flex-direction: column; gap: 6px; }
      .ct-field label { font-size: 15px; font-weight: 600; }
      .ct-field input {
        width: 100%; padding: 10px 12px; border: 1px solid #6F7269; border-radius: 2px; background: #FFFFFF;
        color: #1B1D1A; font: inherit; font-size: 16px;
      }
      .ct-field input:focus { outline: 2px solid #1F4D3A; outline-offset: 1px; }
      .ct-inline-row { display: flex; gap: 8px; }
      .ct-inline-row input { flex: 1; min-width: 0; }
      .ct-field-note { margin: 0; font-size: 14px; color: #8C2F1B; }
      .ct-field-hint { margin: 0; font-size: 14px; color: #4B4F48; }
      .ct-submit-row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
      .ct-confirm { margin: 0; padding: 12px 0; border-top: 1px solid #1B1D1A; border-bottom: 1px solid #1B1D1A; font-size: 15px; }
      .ct-faq details { border-bottom: 1px solid #DCDFDA; padding: 12px 0; }
      .ct-faq summary { font-weight: 600; cursor: pointer; }
      .ct-faq p { margin: 8px 0 0; color: #4B4F48; max-width: 62ch; }
      .ct-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); border: 0; }
      @media (max-width: 600px) {
        .ct-wrap { padding: 0 16px; }
        .ct-map { height: 170px; }
        .ct-hero { padding: 24px 0 32px; }
        .ct-lead { font-size: 16px; }
        .ct-nav { gap: 14px; font-size: 14px; }
        .ct-table th:nth-child(2), .ct-table td:nth-child(2),
        .ct-table th:nth-child(3), .ct-table td:nth-child(3) { display: none; }
        .ct-plan-row { grid-template-columns: auto minmax(0, 1fr); }
        .ct-plan-meta { grid-column: 2; text-align: left; }
        .ct-inline-row { flex-direction: column; }
      }
    </style>
  </head>
  <body>
    <div id="sandbox-root"></div>
    <script type="module" src="./assets/sandbox.js"></script>
  </body>
</html>
`;

fs.writeFileSync(path.join(DIST_DIR, "index.html"), INDEX_HTML, "utf8");
fs.writeFileSync(path.join(DIST_DIR, "plans.html"), SANDBOX_HTML, "utf8");
fs.writeFileSync(path.join(DIST_DIR, ".nojekyll"), "", "utf8");
fs.cpSync(path.join(DEMO_DIR, "fonts"), path.join(DIST_DIR, "fonts"), { recursive: true });

if (fs.existsSync(SEED_PATH)) {
  fs.copyFileSync(SEED_PATH, path.join(DIST_DIR, "seed-sessions.json"));
} else {
  fs.writeFileSync(path.join(DIST_DIR, "seed-sessions.json"), "[]\n", "utf8");
}

console.log("Built static browser demo into demo/dist/");
