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
    <title>replay-kit: Live in-browser demo</title>
    <style>
      *, *::before, *::after { box-sizing: border-box; }
      html, body, #demo-root {
        margin: 0;
        padding: 0;
        height: 100%;
        background: #0B0F1A;
        color: #E2E8F0;
        font-family: "Avenir Next", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      .demo-shell {
        display: flex;
        flex-direction: column;
        min-height: 100%;
        height: 100%;
      }
      .demo-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 8px 16px;
        background: #070A12;
        border-bottom: 1px solid #1E293B;
        flex-shrink: 0;
      }
      .demo-bar-left {
        display: flex;
        align-items: baseline;
        gap: 10px;
      }
      .demo-title {
        font-weight: 700;
        font-size: 15px;
        color: #F8FAFC;
        letter-spacing: -0.01em;
      }
      .demo-subtitle {
        font-size: 12px;
        color: #94A3B8;
      }
      .demo-tabs {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .demo-tab {
        appearance: none;
        border: 1px solid #334155;
        background: transparent;
        color: #CBD5E1;
        border-radius: 6px;
        padding: 6px 12px;
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        font-family: inherit;
      }
      .demo-tab:hover {
        background: #162032;
        color: #FFFFFF;
      }
      .demo-tab-active {
        background: #1D5B41;
        border-color: #1D5B41;
        color: #FFFFFF;
      }
      .demo-bar-right {
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .demo-stat {
        font-size: 12px;
        color: #94A3B8;
      }
      .demo-reset-btn {
        appearance: none;
        border: 1px solid #334155;
        background: transparent;
        color: #CBD5E1;
        border-radius: 6px;
        padding: 5px 10px;
        font-size: 12px;
        cursor: pointer;
        font-family: inherit;
      }
      .demo-reset-btn:hover {
        background: #162032;
        color: #FFFFFF;
      }
      .demo-sandbox-stage {
        flex: 1;
        display: flex;
        flex-direction: column;
        min-height: 0;
        background: #F7F8F5;
      }
      .demo-banner {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 16px;
        background: #111827;
        border-bottom: 1px solid #1E293B;
        font-size: 13px;
        color: #CBD5E1;
      }
      .demo-banner p {
        margin: 0;
        line-height: 1.4;
      }
      .demo-banner code {
        color: #A7F3D0;
        font-size: 12px;
      }
      .demo-inspect-btn {
        appearance: none;
        border: 1px solid #1D5B41;
        background: #1D5B41;
        color: #FFFFFF;
        border-radius: 6px;
        padding: 7px 14px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        font-family: inherit;
        white-space: nowrap;
      }
      .demo-inspect-btn:hover {
        background: #154632;
      }
      .demo-sandbox-iframe {
        flex: 1;
        width: 100%;
        min-height: 620px;
        border: 0;
        background: #F7F8F5;
      }
      .demo-dashboard-stage {
        flex: 1;
        display: flex;
        flex-direction: column;
        min-height: 0;
      }
      .demo-dashboard-stage .rk-root {
        min-height: 0;
        flex: 1;
      }
      .demo-dashboard-stage .rk-workspace {
        height: calc(100vh - 104px);
      }
      @media (max-width: 720px) {
        .demo-bar { padding: 8px 12px; }
        .demo-bar-right { width: 100%; justify-content: space-between; }
        .demo-dashboard-stage .rk-workspace { height: auto; }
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
    <title>Cairn Topo</title>
    <style>
      *, *::before, *::after { box-sizing: border-box; }
      html, body {
        margin: 0;
        padding: 0;
        background: #F7F8F5;
        color: #16241D;
        font-family: "Avenir Next", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        line-height: 1.55;
        -webkit-font-smoothing: antialiased;
      }
      a { color: inherit; }
      .ct-wrap {
        max-width: 880px;
        margin: 0 auto;
        padding: 0 24px;
      }
      .ct-header {
        background: #FFFFFF;
        border-bottom: 1px solid #D6DDD8;
      }
      .ct-header-row {
        height: 58px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
      }
      .ct-brand {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        text-decoration: none;
        font-weight: 700;
        font-size: 16px;
        color: #16241D;
      }
      .ct-nav {
        display: flex;
        align-items: center;
        gap: 20px;
        font-size: 14px;
        color: #4C5E54;
      }
      .ct-nav a {
        text-decoration: none;
      }
      .ct-nav a:hover {
        color: #16241D;
      }
      .ct-main {
        padding-top: 44px;
        padding-bottom: 64px;
      }
      .ct-hero {
        padding-bottom: 40px;
        border-bottom: 1px solid #D6DDD8;
      }
      .ct-hero h1 {
        margin: 0 0 14px 0;
        font-size: clamp(28px, 4.2vw, 40px);
        line-height: 1.15;
        letter-spacing: -0.02em;
        color: #16241D;
        max-width: 18ch;
      }
      .ct-lead {
        margin: 0 0 24px 0;
        font-size: 16px;
        color: #4C5E54;
        max-width: 56ch;
      }
      .ct-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
      }
      .ct-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border-radius: 6px;
        padding: 10px 18px;
        font-size: 14px;
        font-weight: 600;
        text-decoration: none;
        cursor: pointer;
        font-family: inherit;
        border: 1px solid transparent;
      }
      .ct-btn-primary {
        background: #1D5B41;
        color: #FFFFFF;
        border-color: #1D5B41;
      }
      .ct-btn-primary:hover {
        background: #154632;
      }
      .ct-btn-secondary {
        background: #FFFFFF;
        color: #16241D;
        border-color: #BCC6BF;
      }
      .ct-btn-secondary:hover {
        background: #EFF2EE;
      }
      .ct-section {
        padding: 36px 0;
        border-bottom: 1px solid #D6DDD8;
      }
      .ct-section:last-child {
        border-bottom: 0;
      }
      .ct-section-head {
        margin-bottom: 20px;
      }
      .ct-section h2 {
        margin: 0 0 6px 0;
        font-size: 22px;
        letter-spacing: -0.015em;
        color: #16241D;
      }
      .ct-section-head p {
        margin: 0;
        font-size: 14px;
        color: #4C5E54;
        max-width: 60ch;
      }
      .ct-table-wrap {
        overflow-x: auto;
        background: #FFFFFF;
        border: 1px solid #D6DDD8;
        border-radius: 8px;
      }
      .ct-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 14px;
      }
      .ct-table th, .ct-table td {
        padding: 12px 14px;
        text-align: left;
        border-bottom: 1px solid #E8ECE9;
      }
      .ct-table tr:last-child td {
        border-bottom: 0;
      }
      .ct-table th {
        font-weight: 600;
        color: #4C5E54;
        background: #FAFBF9;
      }
      .ct-strong {
        font-weight: 600;
        color: #16241D;
      }
      .ct-tag {
        display: inline-block;
        padding: 2px 8px;
        border: 1px solid #C9D3CC;
        border-radius: 4px;
        font-size: 12px;
        color: #394B42;
        background: #F4F6F3;
      }
      .ct-plan-head {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        justify-content: space-between;
        gap: 16px;
      }
      .ct-billing-group {
        display: inline-flex;
        gap: 8px;
        border: 0;
        padding: 0;
        margin: 0;
      }
      .ct-radio-opt {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 7px 12px;
        border: 1px solid #BCC6BF;
        border-radius: 6px;
        background: #FFFFFF;
        font-size: 13px;
        font-weight: 500;
        color: #16241D;
        cursor: pointer;
      }
      .ct-radio-active {
        border-color: #1D5B41;
        background: #E9F3EE;
        color: #123D2B;
      }
      .ct-plan-list {
        display: flex;
        flex-direction: column;
        gap: 10px;
        border: 0;
        padding: 0;
        margin: 0;
      }
      .ct-plan-row {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        align-items: center;
        gap: 14px;
        padding: 16px 18px;
        border: 1px solid #D6DDD8;
        border-radius: 8px;
        background: #FFFFFF;
        cursor: pointer;
      }
      .ct-plan-row-active {
        border-color: #1D5B41;
        background: #F1F8F4;
      }
      .ct-plan-title {
        font-weight: 700;
        font-size: 15px;
        color: #16241D;
      }
      .ct-plan-desc {
        font-size: 13px;
        color: #4C5E54;
        margin-top: 2px;
      }
      .ct-plan-meta {
        text-align: right;
      }
      .ct-plan-price {
        font-weight: 700;
        font-size: 17px;
        color: #16241D;
      }
      .ct-plan-limit {
        font-size: 12px;
        color: #4C5E54;
      }
      .ct-form {
        max-width: 560px;
        display: flex;
        flex-direction: column;
        gap: 18px;
      }
      .ct-field {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .ct-field label {
        font-size: 13px;
        font-weight: 600;
        color: #16241D;
      }
      .ct-field input, .ct-blocked-zone input {
        width: 100%;
        padding: 10px 12px;
        border: 1px solid #BCC6BF;
        border-radius: 6px;
        background: #FFFFFF;
        color: #16241D;
        font-size: 14px;
        font-family: inherit;
      }
      .ct-field input:focus, .ct-blocked-zone input:focus {
        outline: 2px solid #1D5B41;
        outline-offset: 1px;
      }
      .ct-inline-row {
        display: flex;
        gap: 8px;
      }
      .ct-inline-row input {
        flex: 1;
      }
      .ct-field-note {
        margin: 2px 0 0 0;
        font-size: 13px;
        color: #9A3412;
      }
      .ct-blocked-zone {
        padding: 14px 16px;
        border: 1px dashed #93A399;
        border-radius: 8px;
        background: #F0F3F0;
      }
      .ct-blocked-title {
        font-size: 13px;
        font-weight: 600;
        color: #16241D;
        margin-bottom: 4px;
      }
      .ct-blocked-desc {
        margin: 0 0 10px 0;
        font-size: 12px;
        color: #4C5E54;
      }
      .ct-submit-row {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        align-items: center;
      }
      .ct-confirm {
        padding: 12px 14px;
        border: 1px solid #1D5B41;
        border-radius: 6px;
        background: #E9F3EE;
        color: #123D2B;
        font-size: 13px;
      }
      .ct-faq {
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .ct-faq details {
        border: 1px solid #D6DDD8;
        border-radius: 8px;
        background: #FFFFFF;
        padding: 12px 16px;
      }
      .ct-faq summary {
        font-weight: 600;
        font-size: 14px;
        cursor: pointer;
      }
      .ct-faq p {
        margin: 8px 0 0 0;
        font-size: 14px;
        color: #4C5E54;
      }
      .ct-sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        padding: 0;
        margin: -1px;
        overflow: hidden;
        clip: rect(0, 0, 0, 0);
        border: 0;
      }
      @media (max-width: 600px) {
        .ct-wrap { padding: 0 16px; }
        .ct-main { padding-top: 28px; }
        .ct-table th:nth-child(2),
        .ct-table td:nth-child(2),
        .ct-table th:nth-child(3),
        .ct-table td:nth-child(3) { display: none; }
        .ct-table th, .ct-table td { padding: 10px 10px; font-size: 13px; }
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
fs.writeFileSync(path.join(DIST_DIR, "sandbox.html"), SANDBOX_HTML, "utf8");
fs.writeFileSync(path.join(DIST_DIR, ".nojekyll"), "", "utf8");

if (fs.existsSync(SEED_PATH)) {
  fs.copyFileSync(SEED_PATH, path.join(DIST_DIR, "seed-sessions.json"));
} else {
  fs.writeFileSync(path.join(DIST_DIR, "seed-sessions.json"), "[]\n", "utf8");
}

console.log("Built static browser demo into demo/dist/");
