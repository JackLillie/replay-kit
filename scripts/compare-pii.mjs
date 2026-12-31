// Run after npm run build, with the previous release installed alongside its peers:
// node scripts/compare-pii.mjs ../app/node_modules/replay-kit/dist/core.cjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { redactPiiText } from "../dist/core.mjs";
import { maskReplayInputValue } from "../dist/web.mjs";

if (!process.argv[2]) throw new Error("Pass the previous release's dist/core.cjs");
const previous = createRequire(import.meta.url)(resolve(process.argv[2])).redactPiiText;
let checked = 0;
function compare(text) {
  const expected = previous(text);
  assert.equal(redactPiiText(text), expected);
  assert.equal(maskReplayInputValue(text, null, false), expected);
  checked++;
}

const pieces = [
  "a", "Z", "é", "😀", "\u200c", "\x00", "\r\n", "\t", " ", "!", ".", "_", "%",
  "+", "-", "@", "%40", "(", ")", "/", ",", "0", "1", "4", "5", "9", "jo.doe",
  "example", "com", "co.uk", "eyJ", "eyJhbGciOiJIUzI1NiJ9", "Bearer ",
  "4111 1111 1111 1111", "4111111111111111", "123-45-6789", "+44", "20",
  "7946", "0958", "(020)", "192.168.0.1", "sk_live_abcdefghijklmnop",
  "$$", "\ud800", "\udc00",
];
const samples = [
  "a@b.co", "jo.doe+tag%40mail.example.com", "123-45-6789", "555-234-5678",
  "(555)234-5678", "+44 7911 123456", "+1 (555) 234-5678", "4111111111111111",
  "4111-1111-1111-1111", "4111111111111112", "192.168.100.200",
  "eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4", "Bearer 0123456789abcdef",
  "x".repeat(64) + "@a.co", "x".repeat(65) + "@a.co",
  "0".repeat(13), "1".repeat(19), "0".repeat(20),
];

for (const sample of samples) {
  for (const prefix of pieces) {
    for (const sep of pieces) compare(prefix + sample + sep + sample);
  }
  for (const other of samples) {
    for (const sep of ["", ...pieces]) compare(sample + sep + other);
  }
}

// Mix fragments and whole values reproducibly, including lone UTF-16 surrogates.
let seed = 945629;
function pick(items) {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  return items[seed % items.length];
}
for (let i = 0; i < 50_000; i++) {
  let text = "";
  for (let n = (seed % 19) + 1; n > 0; n--) {
    text += pick(seed % 4 === 1 ? samples : pieces);
  }
  compare(text);
}
compare("a.".repeat(25_000) + "@invalid");
compare("a.".repeat(25_000));
compare("1-".repeat(25_000) + "!");
console.log(`${checked} inputs matched the previous release in core and web.`);
