#!/usr/bin/env node
// Regenerates icons/source.png (1024x1024) used as the input for `tauri icon`.
// Run from the repo root: node desktop-tauri/icons/make-source.mjs
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const sharp = require("../../node_modules/sharp");
const here = path.dirname(fileURLToPath(import.meta.url));

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <rect x="40" y="40" width="944" height="944" rx="200" fill="#0b0d10"/>
  <rect x="40" y="40" width="944" height="944" rx="200" fill="none" stroke="#1f6b46" stroke-width="18"/>
  <g fill="none" stroke="#34c759" stroke-width="26" stroke-linecap="round" stroke-linejoin="round">
    <rect x="292" y="292" width="440" height="440" rx="56"/>
    <rect x="412" y="412" width="200" height="200" rx="28" fill="#123a2a"/>
    <path d="M292 412H180M292 512H180M292 612H180M732 412h112M732 512h112M732 612h112M412 292V180M512 292V180M612 292V180M412 732v112M512 732v112M612 732v112"/>
  </g>
  <circle cx="512" cy="512" r="38" fill="#34c759"/>
</svg>`;

const info = await sharp(Buffer.from(svg))
  .png()
  .toFile(path.join(here, "source.png"));
console.log(`source.png: ${info.width}x${info.height} (${info.size} bytes)`);
