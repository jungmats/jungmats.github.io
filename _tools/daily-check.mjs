#!/usr/bin/env node
/**
 * Once a day: is there anything new to bring onto the site? Writes nothing; tells you
 * with a macOS notification, and keeps a log (~/Library/Logs/eleviq-daily-check.log).
 *
 *   node _tools/daily-check.mjs               run now
 *   node _tools/daily-check.mjs --install     run every day at 09:00 (a launchd agent;
 *                                             a Mac asleep at 9 runs it when it wakes)
 *   node _tools/daily-check.mjs --uninstall   stop the daily run
 *
 * It asks:
 * - LinkedIn: new or changed newsletter editions   (update-news.mjs --dry-run)
 * - Google: new, changed or removed reviews         (update-reviews.mjs --dry-run)
 * - the site: everything check-site.mjs checks, incl. announcements that started or ended
 *   today. Not the offer texts in ~/Documents: macOS does not let background jobs read
 *   that folder (the Stop hook compares them while Claude works on the site).
 *
 * Nothing new: no notification, one line in the log. To bring something in, ask Claude
 * to sync, or run the scripts yourself (see _data/README.md).
 */
import { execFile, execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LABEL = "solutions.eleviq.daily-check";
const PLIST = join(homedir(), "Library/LaunchAgents", `${LABEL}.plist`);
const LOG = join(homedir(), "Library/Logs/eleviq-daily-check.log");
const run = promisify(execFile);
const uid = process.getuid();

/* --------------------------------------------------------- install */

if (process.argv.includes("--install")) {
  const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  mkdirSync(dirname(PLIST), { recursive: true });
  writeFileSync(PLIST, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(process.execPath)}</string>
    <string>${xml(fileURLToPath(import.meta.url))}</string>
  </array>
  <key>WorkingDirectory</key><string>${xml(ROOT)}</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${xml(dirname(process.execPath))}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string></dict>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>9</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>${xml(LOG)}</string>
</dict>
</plist>
`);
  try { execFileSync("launchctl", ["bootout", `gui/${uid}/${LABEL}`], { stdio: "ignore" }); } catch { /* not loaded */ }
  execFileSync("launchctl", ["bootstrap", `gui/${uid}`, PLIST]);
  console.log(`Installed: runs every day at 09:00 (${PLIST}).\nLog: ${LOG}\nRun it now: launchctl kickstart gui/${uid}/${LABEL}`);
  process.exit(0);
}
if (process.argv.includes("--uninstall")) {
  try { execFileSync("launchctl", ["bootout", `gui/${uid}/${LABEL}`], { stdio: "ignore" }); } catch { /* not loaded */ }
  if (existsSync(PLIST)) rmSync(PLIST);
  console.log("Uninstalled: no more daily runs.");
  process.exit(0);
}

/* ------------------------------------------------------------ check */

const tool = (name, ...args) =>
  run(process.execPath, [join(ROOT, "_tools", name), ...args], { cwd: ROOT, timeout: 120000, env: { ...process.env, ELEVIQ_BACKGROUND: "1" } })
    .then(({ stdout }) => ({ ok: true, out: stdout.trim() }))
    .catch((e) => ({ ok: false, out: (e.stderr || e.stdout || e.message).trim() }));

const [news, reviews, site] = await Promise.all([
  tool("update-news.mjs", "--dry-run"),
  tool("update-reviews.mjs", "--dry-run"),
  tool("check-site.mjs"),
]);

const found = []; // short, for the notification
const details = []; // full, for the log

/** The listed items under the dry-run's headings ("New:", "Changed:", …). */
const items = (out) => {
  const blocks = [...out.matchAll(/^([^\n:]+):\n((?:  .*\n?)+)/gm)];
  return blocks.map((m) => ({ label: m[1], lines: m[2].trimEnd().split("\n") }));
};

if (!news.ok) {
  found.push("❌ newsletter: could not read LinkedIn");
  details.push(`❌ update-news --dry-run:\n${news.out}`);
} else if (!/No new articles\./.test(news.out)) {
  const n = items(news.out).reduce((s, b) => s + b.lines.length, 0);
  found.push(`⚠️ ${n} new or changed newsletter edition${n === 1 ? "" : "s"}`);
  details.push(`⚠️ newsletter:\n${news.out}`);
}

if (!reviews.ok) {
  found.push("❌ reviews: could not read Google");
  details.push(`❌ update-reviews --dry-run:\n${reviews.out}`);
} else if (!/No new reviews\./.test(reviews.out)) {
  const parts = items(reviews.out).map((b) => `${b.lines.length} ${b.label.toLowerCase()}`);
  found.push(`⚠️ Google reviews: ${parts.join(", ")}`);
  details.push(`⚠️ reviews:\n${reviews.out}`);
}

if (site.out && !/all good/.test(site.out)) {
  const errors = (site.out.match(/^❌/gm) ?? []).length;
  const notes = (site.out.match(/^⚠️/gm) ?? []).length;
  if (errors) found.push(`❌ site checks: ${errors} problem${errors === 1 ? "" : "s"}`);
  if (notes) found.push(`⚠️ ${/offer texts/.test(site.out) ? "offer texts changed in the methodology" : `${notes} site note${notes === 1 ? "" : "s"}`}`);
  details.push(site.out);
}

const stamp = new Date().toLocaleString("sv-SE").slice(0, 16);
mkdirSync(dirname(LOG), { recursive: true });
appendFileSync(LOG, found.length ? `${stamp}  ${found.join(" · ")}\n${details.join("\n").replace(/^/gm, "    ")}\n` : `${stamp}  ✅ nothing new\n`);

if (found.length) {
  const title = found.some((f) => f.startsWith("❌")) ? "eleviq.solutions: daily check ❌" : "eleviq.solutions: something new";
  try {
    execFileSync("osascript", [
      "-e", "on run argv",
      "-e", "display notification (item 2 of argv) with title (item 1 of argv) sound name \"Submarine\"",
      "-e", "end run",
      title, found.join(" · "),
    ], { stdio: "ignore", timeout: 5000 });
  } catch { /* the log has it */ }
}
console.log(found.length ? `${found.join("\n")}\n\n${details.join("\n")}` : "✅ nothing new");
