#!/usr/bin/env node
/**
 * Keeps the <lastmod> dates in sitemap.xml true: a page's date moves only when its
 * text changes (what a visitor or a search engine reads), not when markup, scripts,
 * asset versions or icons change. Search engines ignore lastmod on sites where it
 * moves for nothing, so this is what keeps it worth reading.
 *
 * What counts as the text: <title>, the meta description and the visible text of the
 * page (tags, comments, <script>, <style>, <svg> and the shared <header> and <footer> removed, entities decoded,
 * whitespace collapsed). Its fingerprint and date are stored per page in
 * _data/lastmod.json.
 *
 *   node _tools/update-lastmod.mjs           update _data/lastmod.json and sitemap.xml
 *   node _tools/update-lastmod.mjs --check   change nothing; exit 1 if a date is out of date
 *   node _tools/update-lastmod.mjs --hook    as the first, for the Claude Code Stop hook:
 *                                            silent unless something changed
 *
 * A changed page gets today's date. A page not yet in _data/lastmod.json gets the date of
 * the commit that introduced its current text (from git history), or today if that text
 * is not committed yet.
 * The articles entries (between <!-- articles:begin/end --> markers) are left to
 * _tools/update-news.mjs.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.env.SITE_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = "https://eleviq.solutions/";
const SITEMAP = join(ROOT, "sitemap.xml");
const STORE = join(ROOT, "_data/lastmod.json");

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", mdash: "—", ndash: "–", hellip: "…", euro: "€", eacute: "é", egrave: "è", agrave: "à", ccedil: "ç" };
function decode(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

/** The text of a page: title, meta description and visible body text. */
export function pageText(html) {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "";
  const desc = /<meta\s+name="description"\s+content="([^"]*)"/i.exec(html)?.[1] ?? "";
  const body = (/<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html)
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|svg|noscript|template|header|footer)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  return [title, desc, body].map((s) => decode(s).replace(/[\s  ]+/g, " ").trim()).join("\n");
}

const fingerprint = (html) => createHash("sha256").update(pageText(html)).digest("hex").slice(0, 12);
const today = () => new Date().toLocaleDateString("sv-SE"); // YYYY-MM-DD, local time

/** "https://eleviq.solutions/fr/" → "fr/index.html" */
function fileOf(loc) {
  let p = loc.slice(SITE.length);
  if (p === "" || p.endsWith("/")) p += "index.html";
  return p;
}

const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

/** Date of the commit that introduced the page's current text, or today if not committed. */
function dateFromHistory(file, fp) {
  let commits;
  try {
    commits = git("log", "--format=%H %ad", "--date=short", "--", file).trim().split("\n").filter(Boolean);
  } catch {
    return today();
  }
  let date = null;
  for (const line of commits) {
    const [hash, d] = line.split(" ");
    let html;
    try { html = git("show", `${hash}:${file}`); } catch { break; }
    if (fingerprint(html) !== fp) break;
    date = d;
  }
  return date ?? today();
}

function run({ check }) {
  const store = existsSync(STORE) ? JSON.parse(readFileSync(STORE, "utf8")) : {};
  const sitemap = readFileSync(SITEMAP, "utf8");
  const articles = /<!-- articles:begin[\s\S]*?<!-- articles:end -->/.exec(sitemap);
  const [aStart, aEnd] = articles ? [articles.index, articles.index + articles[0].length] : [-1, -1];

  const changed = [];
  const missing = [];
  const next = {};
  const out = sitemap.replace(/(<loc>([^<]+)<\/loc>\s*<lastmod>)([^<]*)(<\/lastmod>)/g, (m, pre, loc, old, post, offset) => {
    if (offset >= aStart && offset < aEnd) return m;
    const file = fileOf(loc);
    if (!existsSync(join(ROOT, file))) {
      missing.push(file);
      if (store[file]) next[file] = store[file];
      return m;
    }
    const fp = fingerprint(readFileSync(join(ROOT, file), "utf8"));
    const rec = store[file];
    let date;
    if (rec && rec.text === fp) date = rec.date;
    else if (rec) date = today();
    else date = dateFromHistory(file, fp);
    next[file] = { text: fp, date };
    if (date !== old) changed.push(`${file} ${old} → ${date}`);
    else if (!rec || rec.text !== fp) changed.push(`${file} text changed (date stays ${date})`);
    return `${pre}${date}${post}`;
  });

  const storeOut = JSON.stringify(Object.fromEntries(Object.entries(next).sort()), null, 2) + "\n";
  const storeIn = existsSync(STORE) ? readFileSync(STORE, "utf8") : "";
  if (!check) {
    if (out !== sitemap) writeFileSync(SITEMAP, out);
    if (storeOut !== storeIn) writeFileSync(STORE, storeOut);
  }
  return { changed, missing, dirty: out !== sitemap || storeOut !== storeIn };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  const hook = process.argv.includes("--hook");
  const { changed, missing, dirty } = run({ check });
  const lines = [...changed.map((c) => `  ${c}`), ...missing.map((f) => `  ${f}: in sitemap.xml but no such file`)];
  if (hook) {
    if (dirty || missing.length) {
      const msg = `update-lastmod: ${changed.length ? `sitemap dates updated:\n${lines.join("\n")}` : lines.join("\n")}`;
      console.log(JSON.stringify({ systemMessage: msg }));
    }
  } else if (check) {
    if (dirty || missing.length) {
      console.error(`update-lastmod: out of date:\n${lines.join("\n")}\nRun: node _tools/update-lastmod.mjs`);
      process.exit(1);
    }
    console.log("Sitemap dates are up to date.");
  } else {
    console.log(lines.length ? `Updated:\n${lines.join("\n")}` : "Sitemap dates already up to date.");
  }
  if (missing.length && !hook) process.exitCode = 1;
}
