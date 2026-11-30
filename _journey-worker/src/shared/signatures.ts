// GENERATED from eleviq-lab/shared — do not edit here; run scripts/sync-shared.mjs
/**
 * Signature list and lookups for visitor classification — the single source
 * for every component (logger, visitor dashboard, journey worker). Edit only
 * here; the journey worker gets a synced copy (scripts/sync-shared.mjs).
 *
 * Requirements: agent-analytics/requirements-visitor-evidence.md
 * (consulting-methodology repo) — CLS-2, CLS-4, CLS-7, CLS-8, LOG-8.
 */

export type Kind = "people" | "ai-assistant" | "search" | "ai-training" | "other-bot" | "unknown";

export interface UaSignature {
  /** Matched case-insensitively as a substring of the User-Agent. */
  pattern: string;
  name: string;
  operator: string;
  kind: Exclude<Kind, "people" | "unknown">;
  /**
   * Cloudflare normally attests this name. A visit claiming it without
   * attestation is flagged `contradicted` (CLS-4). Set from observed
   * attestation rates (≥ 90 % excluding ElevIQ's own audit runs, ≥ 10
   * visits), reviewed quarterly (DOC-3). Last set 2026-11-17 from the
   * eleviq.solutions log 2026-09-11 → 2026-11-17.
   */
  cfVerifies: boolean;
}

// Order matters: more specific names before the names they contain
// (ChatGPT-User before GPTBot, Claude-SearchBot before ClaudeBot, …).
// Sourced from Cloudflare's AI Crawl Control bot reference.
export const UA_SIGNATURES: readonly UaSignature[] = [
  { pattern: "ChatGPT-User", name: "ChatGPT-User", operator: "OpenAI", kind: "ai-assistant", cfVerifies: true },
  { pattern: "OAI-SearchBot", name: "OAI-SearchBot", operator: "OpenAI", kind: "search", cfVerifies: true },
  { pattern: "GPTBot", name: "GPTBot", operator: "OpenAI", kind: "ai-training", cfVerifies: true },
  { pattern: "Claude-User", name: "Claude-User", operator: "Anthropic", kind: "ai-assistant", cfVerifies: false },
  { pattern: "Claude-SearchBot", name: "Claude-SearchBot", operator: "Anthropic", kind: "search", cfVerifies: false },
  { pattern: "ClaudeBot", name: "ClaudeBot", operator: "Anthropic", kind: "ai-training", cfVerifies: true },
  { pattern: "Perplexity-User", name: "Perplexity-User", operator: "Perplexity", kind: "ai-assistant", cfVerifies: false },
  { pattern: "PerplexityBot", name: "PerplexityBot", operator: "Perplexity", kind: "search", cfVerifies: false },
  // Google-Extended is a robots.txt token, not a User-Agent; kept so old rows still resolve.
  { pattern: "Google-Extended", name: "Google-Extended", operator: "Google", kind: "ai-training", cfVerifies: false },
  { pattern: "Googlebot", name: "Googlebot", operator: "Google", kind: "search", cfVerifies: true },
  // Google's user-triggered agent ("navigate the web and perform actions upon user request").
  // Signs a subset of requests from agent.bot.goog (see OPERATORS). No visits by 2026-11-30.
  { pattern: "Google-Agent", name: "Google-Agent", operator: "Google", kind: "ai-assistant", cfVerifies: false },
  { pattern: "bingbot", name: "Bingbot", operator: "Microsoft", kind: "search", cfVerifies: true },
  { pattern: "meta-externalagent", name: "meta-externalagent", operator: "Meta", kind: "ai-training", cfVerifies: false },
  // Link previews for shared posts — other-bot (§5.2), not search.
  { pattern: "facebookexternalhit", name: "facebookexternalhit", operator: "Meta", kind: "other-bot", cfVerifies: true },
  { pattern: "DuckDuckBot", name: "DuckDuckBot", operator: "DuckDuckGo", kind: "search", cfVerifies: true },
  { pattern: "Bytespider", name: "Bytespider", operator: "ByteDance", kind: "ai-training", cfVerifies: false },
  { pattern: "Applebot", name: "Applebot", operator: "Apple", kind: "search", cfVerifies: true },
  { pattern: "Amazonbot", name: "Amazonbot", operator: "Amazon", kind: "ai-training", cfVerifies: true },
  { pattern: "CCBot", name: "CCBot", operator: "Common Crawl", kind: "ai-training", cfVerifies: false },
  { pattern: "MistralAI-User", name: "MistralAI-User", operator: "Mistral", kind: "ai-assistant", cfVerifies: false },
  // Exa: ExaUser fetches live on a user's or an Exa-API app's request (used by Instinct, among
  // others — the request does not name the app); ExaSearchBot crawls. cfVerifies false: too few
  // observed visits (1 ExaSearchBot, 0 ExaUser by 2026-11-30) to set it.
  { pattern: "ExaUser", name: "ExaUser", operator: "Exa", kind: "ai-assistant", cfVerifies: false },
  { pattern: "ExaSearchBot", name: "ExaSearchBot", operator: "Exa", kind: "search", cfVerifies: false },
  // Signers seen on eleviq.solutions 2026-11-17 → 2026-11-30 (site-logger/scripts/signers.mjs),
  // added with their OPERATORS entry so unsigned visits are named too. cfVerifies false: too
  // few visits to set it (DOC-3).
  { pattern: "RiverBot", name: "RiverBot", operator: "River", kind: "ai-training", cfVerifies: false },
  { pattern: "AhrefsBot", name: "AhrefsBot", operator: "Ahrefs", kind: "other-bot", cfVerifies: false },
  // ibou's four crawlers (https://www.ibou.com/crawlers.html).
  { pattern: "ibou-search", name: "ibou-search", operator: "ibou", kind: "search", cfVerifies: false },
  { pattern: "ibou-discovery", name: "ibou-discovery", operator: "ibou", kind: "search", cfVerifies: false },
  { pattern: "ibou-images", name: "ibou-images", operator: "ibou", kind: "search", cfVerifies: false },
  { pattern: "ibou-news", name: "ibou-news", operator: "ibou", kind: "search", cfVerifies: false },
  // Babbar's SEO crawler (UA links babbar.tech); its visits arrive signed by ibou.io, so it is
  // filed under ibou for the same-operator rule (deriveVisitor). Not on ibou's crawler page.
  { pattern: "Barkrowler", name: "Barkrowler", operator: "ibou", kind: "other-bot", cfVerifies: false },
  { pattern: "AIWebIndex", name: "AIWebIndex", operator: "Lyrenth", kind: "search", cfVerifies: false },
  { pattern: "Pandalytics", name: "Pandalytics", operator: "DomainsBot", kind: "other-bot", cfVerifies: false },
  // Link previews (embeds), like facebookexternalhit.
  { pattern: "Iframely", name: "Iframely", operator: "Iframely", kind: "other-bot", cfVerifies: false },
];

export function matchUserAgent(ua: string | null | undefined): UaSignature | null {
  if (!ua) return null;
  const lower = ua.toLowerCase();
  return UA_SIGNATURES.find((s) => lower.includes(s.pattern.toLowerCase())) ?? null;
}

export function signatureByName(name: string | null | undefined): UaSignature | null {
  if (!name) return null;
  return UA_SIGNATURES.find((s) => s.name === name) ?? null;
}

// A real browser's UA contains "Mozilla/5.0" plus an engine/browser token.
// HTTP libraries ("python-requests/2.x", "curl/8.x", …) fail this test.
const BROWSER_TOKENS = ["AppleWebKit", "Gecko", "Chrome", "Safari", "Firefox", "Edg/", "OPR/"];

/** Browser-shaped UAs that announce automation (CLS-8). */
export const AUTOMATION_MARKERS: readonly string[] = [
  "HeadlessChrome",
  "Lighthouse",
  "PhantomJS",
  "Puppeteer",
  "Playwright",
  "Selenium",
  "Cypress",
];

/**
 * Looks like a person's browser: "Mozilla/5.0" + an engine token, no
 * automation marker (CLS-8), and no recognised bot name — several bots
 * (GPTBot, ChatGPT-User) use browser-shaped UAs.
 */
export function isBrowserUserAgent(ua: string | null | undefined): boolean {
  if (!ua) return false;
  if (!ua.includes("Mozilla/5.0")) return false;
  if (matchUserAgent(ua)) return false;
  if (!BROWSER_TOKENS.some((t) => ua.includes(t))) return false;
  const lower = ua.toLowerCase();
  return !AUTOMATION_MARKERS.some((m) => lower.includes(m.toLowerCase()));
}

/** Cloudflare verified-bot category → kind (CLS-2). Null when not attested. */
export function mapCloudflareCategory(category: string | null | undefined): Kind | null {
  if (!category) return null;
  switch (category) {
    case "AI Assistant":
      return "ai-assistant";
    case "AI Search":
    case "Search Engine Crawler":
      return "search";
    case "AI Crawler":
      return "ai-training";
    default:
      // Observed: Search Engine Optimization, Monitoring & Analytics,
      // Page Preview, Feed Fetcher, Webhooks — all non-AI automation.
      return "other-bot";
  }
}

// AI assistant chat UIs — a Referer from one of these means a person clicked
// a link the assistant showed them (CLS-7), not that the assistant fetched.
export const REFERRER_HOSTS: Readonly<Record<string, string>> = {
  "chatgpt.com": "ChatGPT",
  "chat.openai.com": "ChatGPT",
  "perplexity.ai": "Perplexity",
  "www.perplexity.ai": "Perplexity",
  "claude.ai": "Claude",
  "copilot.microsoft.com": "Copilot",
  "gemini.google.com": "Gemini",
  "you.com": "You.com",
};

/** `utm_source` values assistants add to links (lower-cased). */
export const UTM_SOURCES: Readonly<Record<string, string>> = {
  "chatgpt.com": "ChatGPT",
  chatgpt: "ChatGPT",
  openai: "ChatGPT",
  perplexity: "Perplexity",
  "perplexity.ai": "Perplexity",
  "claude.ai": "Claude",
  claude: "Claude",
  copilot: "Copilot",
  "copilot.microsoft.com": "Copilot",
  gemini: "Gemini",
  "gemini.google.com": "Gemini",
};

export type ReferralSignal = "referer" | "utm";
export interface Referral {
  by: string;
  signal: ReferralSignal;
}

/** Referer host first, then `utm_source` of the page URL. */
export function classifyReferral(referer: string | null | undefined, pageUrl?: string | null): Referral | null {
  if (referer) {
    try {
      const by = REFERRER_HOSTS[new URL(referer).hostname.toLowerCase()];
      if (by) return { by, signal: "referer" };
    } catch {
      // not a URL — ignore
    }
  }
  if (pageUrl) {
    try {
      const utm = new URL(pageUrl).searchParams.get("utm_source");
      const by = utm ? UTM_SOURCES[utm.trim().toLowerCase()] : undefined;
      if (by) return { by, signal: "utm" };
    } catch {
      // not a URL — ignore
    }
  }
  return null;
}

/** Public Ed25519 JWK (never the private part). */
export interface PublicJwk {
  kty: "OKP";
  crv: "Ed25519";
  x: string;
  alg?: string;
  kid?: string;
}

export interface Operator {
  /** Exact origin as it appears in `Signature-Agent`, e.g. "https://chatgpt.com". */
  origin: string;
  operator: string;
  product: string;
  kind: Exclude<Kind, "people" | "unknown">;
  /**
   * Demo key whose private half is published for testing. Accepted only
   * where the deployment enables it (eleviq.solutions), never on client
   * sites — there it would let anyone appear Verified (LOG-8).
   */
  demo?: boolean;
  /** Keys checked locally, without fetching a directory. */
  localKeys?: readonly PublicJwk[];
}

/**
 * Operator allow-list (LOG-8). Key directories are fetched only for these
 * origins; a URL taken from a request is never fetched otherwise. Adding an
 * operator is one entry, reviewed quarterly (DOC-1).
 */
export const OPERATORS: readonly Operator[] = [
  // Directory confirmed live 2026-09-11 (eleviq-lab/gateway/src/lib/registry.ts).
  { origin: "https://chatgpt.com", operator: "OpenAI", product: "ChatGPT agent", kind: "ai-assistant" },
  // Meta's Muse agent. Directory confirmed live 2026-11-30 (2 Ed25519 keys). Muse signs only
  // part of its requests (since Oct/Nov 2026), from muse.ai only since 2026-11-09 (before:
  // www.meta.com, which also signs other Meta bots, so it is not listed). Its UA is a plain
  // Chrome-on-Linux string with no agent name, so there is no UA_SIGNATURES entry: unsigned
  // Muse requests look like people.
  { origin: "https://muse.ai", operator: "Meta", product: "Muse", kind: "ai-assistant" },
  // Exa's ExaUser fetcher. Directory confirmed live 2026-11-30 (1 Ed25519 key). crawler.exa.ai
  // (ExaSearchBot, seen signing here 2026-11-26) serves a different key and is not listed:
  // one report shows ExaUser signing from it, which would turn real requests into "invalid".
  { origin: "https://exauser.crawler.exa.ai", operator: "Exa", product: "ExaUser", kind: "ai-assistant" },
  // Google-Agent (experimental, subset of requests signed). Directory confirmed live 2026-11-30
  // (5 Ed25519 keys with short `kid`s — matched as well as thumbprints, see signature-check.ts).
  { origin: "https://agent.bot.goog", operator: "Google", product: "Google-Agent", kind: "ai-assistant" },
  // Browserbase: cloud browsers that AI agents run on (one of Cloudflare's first signed agents).
  // A valid signature proves the request came through Browserbase, not whose agent it is.
  // Directory confirmed live 2026-11-30 at www.browserbase.com (2 Ed25519 keys); the bare domain
  // redirects there. Both listed because it is not known which one Signature-Agent names.
  { origin: "https://www.browserbase.com", operator: "Browserbase", product: "Browserbase", kind: "ai-assistant" },
  { origin: "https://browserbase.com", operator: "Browserbase", product: "Browserbase", kind: "ai-assistant" },
  // Signers seen on eleviq.solutions 2026-11-17 → 2026-11-30, all directories live 2026-11-30
  // (site-logger/scripts/signers.mjs --probe). Crawlers and SEO bots too: a checked signature
  // names them better than a Cloudflare category. When a User-Agent name of the same operator
  // is on the list, it sets the name and kind (deriveVisitor).
  { origin: "https://river.ai", operator: "River", product: "RiverBot", kind: "ai-training" },
  { origin: "https://ahrefs.com", operator: "Ahrefs", product: "AhrefsBot", kind: "other-bot" },
  { origin: "https://ibou.io", operator: "ibou", product: "ibou", kind: "search" },
  { origin: "https://api.lyrenth.com", operator: "Lyrenth", product: "AIWebIndex", kind: "search" },
  { origin: "https://bot.duckduckgo.com", operator: "DuckDuckGo", product: "DuckDuckBot", kind: "search" },
  { origin: "https://domainsbot.com", operator: "DomainsBot", product: "Pandalytics", kind: "other-bot" },
  { origin: "https://iframely.com", operator: "Iframely", product: "Iframely", kind: "other-bot" },
  // ExaSearchBot. ExaUser signs from exauser.crawler.exa.ai (above) with a different key.
  { origin: "https://crawler.exa.ai", operator: "Exa", product: "ExaSearchBot", kind: "search" },
  {
    origin: "https://eleviq.solutions",
    operator: "ElevIQ",
    product: "ElevIQ demo agent",
    kind: "ai-assistant",
    demo: true,
    // Public half of eleviq-lab/gateway/keys/demo-agent.jwk.json.
    localKeys: [
      { kty: "OKP", crv: "Ed25519", alg: "EdDSA", kid: "eleviq-lab-demo-agent", x: "flVbVXE7eUkNMzaUZnvc3xPCejXb9cHB1IYTrwFLgic" },
    ],
  },
];

/** Allow-listed operator for a `Signature-Agent` host or origin. */
export function operatorByHost(hostOrOrigin: string | null | undefined): Operator | null {
  if (!hostOrOrigin) return null;
  let host = hostOrOrigin.toLowerCase();
  try {
    if (host.includes("://")) host = new URL(host).host;
  } catch {
    return null;
  }
  return OPERATORS.find((o) => new URL(o.origin).host === host) ?? null;
}
