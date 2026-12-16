#!/usr/bin/env node
/**
 * Checks the whole site in one go; run by the Claude Code Stop hook (.claude/settings.json).
 *
 *   node _tools/check-site.mjs                        report; exit 1 on a problem
 *   node _tools/check-site.mjs --hook                 for the Stop hook: also updates the sitemap
 *                                                     dates, reports to Claude Code and as a macOS
 *                                                     notification when something is wrong
 *   node _tools/check-site.mjs --mark-offers-synced   record that the offer texts of the
 *                                                     consulting-methodology repo are on the site
 *
 * What it checks:
 * - generated files: the --check of version-assets, build-prices (incl. the product feed),
 *   update-news, update-announcements, update-reviews and update-lastmod (none of them fetches);
 * - product feed: feeds/*.jsonl has one product per line, and every URL in it exists;
 * - pages: every JSON-LD block parses; every internal link and image exists (pages, llms.txt);
 *   every public page is in sitemap.xml; lang.js only on pages with a .lang-switch link
 *   with hreflang, and the other way round; every ElevIQ page's footer links to About,
 *   Contact, Privacy, Articles and llms.txt; the home pages' Contact tile matches contact.html;
 * - warning only: offer texts changed in the consulting-methodology repo since the last copy
 *   (_data/offer-sync.json). Skipped when that repo is not on this machine.
 */
import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const ROOT = process.env.SITE_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = "https://eleviq.solutions";
const HOOK = process.argv.includes("--hook");

/** Pages that are not part of the ElevIQ site proper: no sitemap entry, no ElevIQ footer. */
const OUTSIDE = [
  /^voilo\//, //               the voilo app's own pages
  /^tools\//, //               standalone tools
  /^applications\.html$/, //   former MediChecker pages
  /^privacy_medichecker\.html$/,
];
const FOOTER = {
  en: ["/about.html", "/contact.html", "/privacy.html", "/articles/", "/llms.txt"],
  fr: ["/fr/about.html", "/fr/contact.html", "/fr/privacy.html", "/fr/articles/", "/llms.txt"],
};

const errors = [];
const warnings = [];

/* ------------------------------------------------------------- helpers */

function htmlFiles(dir = ROOT) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith("_") || e.name.startsWith(".") || e.name === "node_modules") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...htmlFiles(p));
    else if (e.name.endsWith(".html")) out.push(relative(ROOT, p).split("\\").join("/"));
  }
  return out.sort();
}

/** The file a link points to (site-relative), or null for links that are not to this site. */
function target(link, fromFile) {
  let u = link.trim();
  if (!u || /^(#|mailto:|tel:|javascript:|data:|sms:)/i.test(u) || /[{}$`]/.test(u)) return null;
  if (u.startsWith(SITE + "/") || u === SITE) u = u.slice(SITE.length) || "/";
  else if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(u)) return null;
  u = u.replace(/[?#].*$/, "");
  if (!u) return null;
  let p = u.startsWith("/") ? u.slice(1) : posix.join(posix.dirname(fromFile), u);
  p = posix.normalize(p).replace(/^\.\//, "");
  try { p = decodeURIComponent(p); } catch { /* keep as is */ }
  return p;
}
function exists(p) {
  if (p === "" || p.endsWith("/")) return existsSync(join(ROOT, p, "index.html"));
  const f = join(ROOT, p);
  if (!existsSync(f)) return false;
  return statSync(f).isDirectory() ? existsSync(join(f, "index.html")) : true;
}
const lang = (file) => (file.startsWith("fr/") ? "fr" : "en");
const outside = (file) => OUTSIDE.some((re) => re.test(file));

/* ---------------------------------------------------------- the pages */

const files = htmlFiles();
const html = new Map(files.map((f) => [f, readFileSync(join(ROOT, f), "utf8")]));
const sitemap = readFileSync(join(ROOT, "sitemap.xml"), "utf8");
const inSitemap = new Set(
  [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => {
    const p = m[1].slice(SITE.length + 1);
    return p === "" || p.endsWith("/") ? p + "index.html" : p;
  }),
);

for (const [file, src] of html) {
  // JSON-LD
  for (const m of src.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { JSON.parse(m[1]); } catch (e) { errors.push(`${file}: JSON-LD does not parse (${e.message})`); }
  }

  // internal links and images (comments and scripts left out)
  const markup = src.replace(/<!--[\s\S]*?-->/g, "").replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (s) => s.replace(/>[\s\S]*<\//, "></"));
  const broken = new Set();
  for (const m of markup.matchAll(/\s(?:href|src|poster|content)="([^"]*)"/gi)) {
    if (m[0].trimStart().startsWith("content=") && !m[1].startsWith(SITE)) continue;
    const t = target(m[1], file);
    if (t !== null && !exists(t)) broken.add(m[1]);
  }
  for (const m of markup.matchAll(/\ssrcset="([^"]*)"/gi)) {
    for (const part of m[1].split(",")) {
      const t = target(part.trim().split(/\s+/)[0], file);
      if (t !== null && !exists(t)) broken.add(part.trim());
    }
  }
  for (const b of broken) errors.push(`${file}: broken link ${b}`);

  // sitemap
  const noindex = /<meta[^>]+name="robots"[^>]+noindex/i.test(src);
  if (!noindex && !outside(file) && file !== "404.html" && !inSitemap.has(file)) errors.push(`${file}: not in sitemap.xml`);
  if (noindex && inSitemap.has(file)) errors.push(`${file}: in sitemap.xml but marked noindex`);

  // lang.js and the language switch
  const hasLangJs = /<script[^>]+src="[^"]*\/?lang\.js(\?[^"]*)?"/i.test(markup);
  const switchLink = /class="lang-switch"[^>]*>[\s\S]*?<a\b([^>]*)>/i.exec(markup);
  if (hasLangJs && !switchLink) errors.push(`${file}: loads lang.js but has no .lang-switch link (one-language pages must not load it)`);
  if (switchLink && !hasLangJs) errors.push(`${file}: has a .lang-switch link but does not load lang.js`);
  if (switchLink && !/\shreflang="/.test(switchLink[1])) errors.push(`${file}: the .lang-switch link has no hreflang`);

  // footer
  if (!outside(file)) {
    const footer = /<footer\b[\s\S]*?<\/footer>/i.exec(src)?.[0];
    if (!footer) errors.push(`${file}: no footer`);
    else {
      const links = new Set([...footer.matchAll(/href="([^"]*)"/g)].map((m) => "/" + (target(m[1], file) ?? "")));
      const missing = FOOTER[lang(file)].filter((l) => !links.has(l) && !links.has(l + (l.endsWith("/") ? "index.html" : "")));
      if (missing.length) errors.push(`${file}: footer lacks ${missing.join(", ")}`);
    }
  }
}

// the Contact tile on the home pages is a copy of contact.html's first tile
const tile = (src, heading) =>
  /<!-- Same content as [^>]*-->\s*(<section[\s\S]*?<\/section>)/.exec(src)?.[1]
    .replace(new RegExp(`<${heading}\\b[^>]*>`, "g"), "<hN>")
    .replace(new RegExp(`</${heading}>`, "g"), "</hN>")
    .replace(/\s+/g, " ");
for (const [home, contact] of [["index.html", "contact.html"], ["fr/index.html", "fr/contact.html"]]) {
  const a = tile(html.get(home) ?? "", "h2");
  const b = tile(html.get(contact) ?? "", "h1");
  if (!a || !b) errors.push(`${home} / ${contact}: Contact tile not found (it follows a "Same content as" comment)`);
  else if (a !== b) errors.push(`${home}: the Contact tile differs from the first tile of ${contact}`);
}

// llms.txt links
const llms = readFileSync(join(ROOT, "llms.txt"), "utf8");
for (const m of llms.matchAll(/https:\/\/eleviq\.solutions\/[^\s)\]>"'`]*/g)) {
  const t = target(m[0].replace(/[.,;:]+$/, ""), "llms.txt");
  if (t !== null && !exists(t)) errors.push(`llms.txt: broken link ${m[0]}`);
}

/* ------------------------------------------------------- product feed */

const feedFile = join(ROOT, "feeds/openai-product-feed.jsonl");
if (!existsSync(feedFile)) errors.push("feeds/openai-product-feed.jsonl is missing (run node _tools/build-prices.mjs)");
else {
  const bad = [];
  readFileSync(feedFile, "utf8").split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    let row;
    try { row = JSON.parse(line); } catch { return bad.push(i + 1); }
    for (const k of ["url", "image_url", "seller_url", ...(row.additional_image_urls ?? []).map((_, j) => j)]) {
      const u = typeof k === "number" ? row.additional_image_urls[k] : row[k];
      const t = u && target(u, "");
      if (t !== null && t !== undefined && !exists(t)) errors.push(`feeds/openai-product-feed.jsonl (${row.item_id}): ${u} does not exist`);
    }
  });
  if (bad.length) errors.push(`feeds/openai-product-feed.jsonl: lines ${bad.length > 3 ? `${bad.slice(0, 3).join(", ")}…` : bad.join(", ")} are not one complete product each (JSONL needs one per line; run node _tools/build-prices.mjs)`);
}

/* ------------------------------------------- offers in the methodology */

const sync = JSON.parse(readFileSync(join(ROOT, "_data/offer-sync.json"), "utf8"));
const repo = sync.repo.replace(/^~/, homedir());
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
if (process.argv.includes("--mark-offers-synced")) {
  const head = git("rev-parse", "HEAD");
  writeFileSync(join(ROOT, "_data/offer-sync.json"), JSON.stringify({ ...sync, synced: head }, null, 2) + "\n");
  console.log(`Offer texts marked as copied up to ${head.slice(0, 7)}.`);
  process.exit(0);
}
if (existsSync(join(repo, ".git"))) {
  try {
    const specs = sync.paths.map((p) => `:(glob)${p}`);
    const log = git("log", "--format=%h %ad %s", "--date=short", `${sync.synced}..HEAD`, "--", ...specs);
    const dirty = git("status", "--porcelain", "--", ...specs);
    if (log) warnings.push(`offer texts changed in consulting-methodology since the last copy:\n    ${log.split("\n").join("\n    ")}`);
    if (dirty) warnings.push(`uncommitted offer text changes in consulting-methodology:\n    ${dirty.split("\n").join("\n    ")}`);
  } catch {
    // a background job (daily-check, launchd) may not read ~/Documents: macOS privacy, not a problem
    let readable = true;
    try { readdirSync(repo); } catch { readable = false; }
    if (readable) warnings.push(`could not compare offer texts with consulting-methodology (is ${sync.synced.slice(0, 7)} still there?)`);
    else if (!process.env.ELEVIQ_BACKGROUND) warnings.push(`not allowed to read ${sync.repo}: offer texts not compared`);
  }
}

/* -------------------------------------------- the generators' --check */

const run = promisify(execFile);
const tools = ["version-assets", "build-prices", "update-news", "update-announcements", "update-reviews"];
if (HOOK) {
  // the hook keeps the sitemap dates current itself, then checks the rest
  try {
    const { stdout } = await run("node", [join(ROOT, "_tools/update-lastmod.mjs")], { cwd: ROOT });
    if (stdout.startsWith("Updated:")) warnings.push(`sitemap dates ${stdout.trim().replace(/^Updated:/, "updated:")}`);
  } catch (e) {
    errors.push(`update-lastmod: ${(e.stderr || e.stdout || e.message).trim()}`);
  }
} else tools.push("update-lastmod");
await Promise.all(
  tools.map((t) =>
    run("node", [join(ROOT, `_tools/${t}.mjs`), "--check"], { cwd: ROOT, timeout: 20000 }).catch((e) => {
      errors.push(`${t}: ${(e.stderr || e.stdout || e.message).trim()}`);
    }),
  ),
);

/* -------------------------------------------------------------- report */

const text = [
  ...errors.map((e) => `❌ ${e}`),
  ...warnings.map((w) => `⚠️ ${w}`),
].join("\n");

function notify(title, message) {
  if (process.platform !== "darwin") return;
  try {
    execFileSync("osascript", [
      "-e", "on run argv",
      "-e", "display notification (item 2 of argv) with title (item 1 of argv) sound name \"Submarine\"",
      "-e", "end run",
      title, message,
    ], { stdio: "ignore", timeout: 5000 });
  } catch { /* notifications are a convenience */ }
}

if (HOOK) {
  // a short line in the terminal every time, details when there is something to see
  const plural = (n, w) => `${n} ${w}${n > 1 ? "s" : ""}`;
  const summary = errors.length
    ? `❌ site checks: ${plural(errors.length, "problem")}${warnings.length ? `, ${plural(warnings.length, "note")}` : ""}`
    : warnings.length
      ? `⚠️ site checks passed, ${plural(warnings.length, "note")}`
      : "✅ site checks passed";
  console.log(JSON.stringify({ systemMessage: text ? `${summary}\n${text}` : summary }));
  if (errors.length || warnings.length) {
    const first = (errors[0] ?? warnings[0]).split("\n")[0];
    const title = errors.length ? `eleviq.solutions: ${errors.length} problem${errors.length > 1 ? "s" : ""}` : "eleviq.solutions";
    const more = errors.length + warnings.length > 1 ? ` (+${errors.length + warnings.length - 1} more)` : "";
    notify(title, first + more);
  }
} else {
  console.log(text || "✅ check-site: all good.");
  if (errors.length) process.exitCode = 1;
}
