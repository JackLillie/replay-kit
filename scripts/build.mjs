import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const ROOT = path.resolve(import.meta.dirname, "..");
const DIST = path.join(ROOT, "dist");

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

const EXTERNAL = [
  "react",
  "react-dom",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
  "rrweb",
  "@rrweb/types",
  "fflate",
  "zod",
  "@aws-sdk/client-s3",
  "pg",
];

const ENTRIES = [
  { name: "index", file: "src/index.ts", platform: "neutral", client: false },
  { name: "core", file: "src/core.ts", platform: "neutral", client: false },
  { name: "server", file: "src/server.ts", platform: "node", client: false },
  { name: "mcp", file: "src/mcp.ts", platform: "node", client: false },
  { name: "web", file: "src/web.ts", platform: "browser", client: true },
  { name: "native", file: "src/native.ts", platform: "neutral", client: false },
  { name: "ui", file: "src/ui.ts", platform: "browser", client: true },
];

for (const entry of ENTRIES) {
  const common = {
    entryPoints: [path.join(ROOT, entry.file)],
    bundle: true,
    treeShaking: true,
    minifySyntax: true,
    minifyWhitespace: true,
    minifyIdentifiers: entry.name === "web" || entry.name === "native",
    external: EXTERNAL,
    target: "es2022",
    jsx: "automatic",
    platform: entry.platform === "node" ? "node" : "neutral",
    mainFields: entry.platform === "browser" ? ["browser", "module", "main"] : ["module", "main"],
    banner: entry.client ? { js: '"use client";' } : undefined,
    sourcemap: false,
    logLevel: "info",
  };

  await build({
    ...common,
    format: "esm",
    outfile: path.join(DIST, `${entry.name}.mjs`),
  });

  await build({
    ...common,
    format: "cjs",
    outfile: path.join(DIST, `${entry.name}.cjs`),
  });
}

execFileSync(
  process.execPath,
  [
    path.join(ROOT, "node_modules/typescript/bin/tsc"),
    "-p",
    path.join(ROOT, "tsconfig.build.json"),
  ],
  { stdio: "inherit", cwd: ROOT }
);

console.log("Built replay-kit into dist/");
