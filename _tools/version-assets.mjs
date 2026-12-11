#!/usr/bin/env node
/**
 * Adds a version to every link to the site's shared CSS and JavaScript files, so a
 * changed file gets a new URL and no cache (Cloudflare keeps them for 4 hours,
 * browsers too) can serve the old copy:
 *   href="styles.css"  →  href="styles.css?v=3f9a1c2e"
 * The version is the start of the file's SHA-256: it changes exactly when the file does.
 *
 *   node _tools/version-assets.mjs           rewrite the links in every page
 *   node _tools/version-assets.mjs --check   change nothing; exit 1 if a link is out of date
 *
 * Run it after changing styles.css, lang.js or announcements.js (before pushing).
 * The other _tools scripts use versioned() for the pages they generate, so both agree.
 * Folders starting with "_" or "." are skipped (not served).
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.env.SITE_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), "..");
export const ASSETS = ["styles.css", "lang.js", "announcements.js"];

const cache = new Map();
/** The version of a shared file: the first 8 hex digits of its SHA-256. */
export function version(asset) {
  if (!cache.has(asset)) cache.set(asset, createHash("sha256").update(readFileSync(join(ROOT, asset))).digest("hex").slice(0, 8));
  return cache.get(asset);
}

/** "/styles.css" → "/styles.css?v=3f9a1c2e" (for pages written by the other scripts). */
export function versioned(url) {
  const asset = url.replace(/^(\.\.\/)*\/?/, "");
  return `${url}?v=${version(asset)}`;
}

/** A page with every link to a shared file versioned. Links look like ="styles.css", ="../styles.css" or ="/styles.css". */
export function versionLinks(html) {
  let out = html;
  for (const asset of ASSETS) {
    const re = new RegExp(`((?:href|src)="(?:\\.\\./)*/?)${asset.replace(/\./g, "\\.")}(?:\\?v=[^"]*)?"`, "g");
    out = out.replace(re, (_, prefix) => `${prefix}${asset}?v=${version(asset)}"`);
  }
  return out;
}

function htmlFiles(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith("_") || e.name.startsWith(".") || e.name === "node_modules") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...htmlFiles(p));
    else if (e.name.endsWith(".html")) out.push(p);
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  const changed = [];
  for (const file of htmlFiles(ROOT)) {
    const html = readFileSync(file, "utf8");
    const out = versionLinks(html);
    if (out === html) continue;
    changed.push(relative(ROOT, file));
    if (!check) writeFileSync(file, out);
  }
  const versions = ASSETS.map((a) => `${a}?v=${version(a)}`).join(", ");
  if (check) {
    if (changed.length) {
      console.error(`version-assets: out of date: ${changed.join(", ")}. Run: node _tools/version-assets.mjs`);
      process.exit(1);
    }
    console.log(`Asset links are up to date (${versions}).`);
  } else {
    console.log(changed.length ? `Updated ${changed.length} page(s) to ${versions}.` : `All pages already use ${versions}.`);
  }
}
