/**
 * ElevIQ booking gateway — one Cloudflare Worker, two doors to the same
 * booking backend (the Google Apps Script behind /booking/):
 *
 *   1. Plain HTTP API for autonomous agents (documented in llms.txt):
 *        GET  /slots?lang=en|fr   — list bookable slots
 *        POST /book               — book a slot (JSON body)
 *   2. MCP server for connected assistants (Streamable HTTP, stateless):
 *        POST /mcp                — tools: list_slots, book_slot, join_waitlist
 *
 * Both doors share the same pipeline: validate → rate-limit → stamp
 * attribution (self-declared `via`, User-Agent, Cloudflare verified-bot
 * signal, and — if the request is signed — a verified Web Bot Auth
 * identity) → forward to the Apps Script. The MCP write tools take the same
 * `via` attribution field as the REST endpoints (default "mcp"). The human
 * booking page keeps talking to the Apps Script directly and is untouched.
 *
 * Web Bot Auth (RFC 9421 HTTP Message Signatures, Ed25519) — production
 * port of the eleviq-lab Demo 1 pattern, see ./verify.js. Our own key
 * directory is published at eleviq.solutions/.well-known/http-message-
 * signatures-directory; verification of a signed request happens here,
 * additively — it never blocks a request, only enriches attribution.
 */
import { checkSignedAgent, signedAgentLabel } from './verify.js';
// The site's committed /.well-known/ files, bundled as text (see [[rules]] in
// wrangler.toml). GitHub Pages serves extension-less files as
// application/octet-stream, so the Worker serves these two on eleviq.solutions
// with the media types their specs require. The repo files stay the source.
import apiCatalog from '../../../.well-known/api-catalog';
import signaturesDirectory from '../../../.well-known/http-message-signatures-directory';

const SITE_HOST = 'eleviq.solutions';
const WELL_KNOWN = {
  // RFC 9727
  '/.well-known/api-catalog': {
    body: apiCatalog,
    type: 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
  },
  // draft-meunier-http-message-signatures-directory (Web Bot Auth)
  '/.well-known/http-message-signatures-directory': {
    body: signaturesDirectory,
    type: 'application/http-message-signatures-directory+json',
  },
};

const APPS_SCRIPT_URL =
  'https://script.google.com/macros/s/AKfycbyH4RMe-lfQrzbEmCRzDufaOzpUaYpmTTr1Ghn2AfpbCuijNYLUS1_2KJJIPwc2ycFMvQ/exec';

const GATEWAY_VERSION = '2026-12-09-journeys-catalog';

// Set per request in fetch(); holds the Worker bindings, including the
// GATEWAY_SECRET that authenticates this Worker to the Apps Script
// (stored encrypted at Cloudflare via `wrangler secret put GATEWAY_SECRET`).
let ENV = null;

// Field length caps — user-supplied text ends up embedded in the emails the
// backend sends, so everything is truncated before forwarding.
const CAPS = { name: 120, email: 200, topic: 500, via: 120 };

function cap(value, max) {
  return String(value || '').trim().slice(0, max);
}

// MCP protocol versions this server can speak (newest first).
const MCP_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version',
};

export default {
  async fetch(request, env) {
    ENV = env;
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // Site discovery files (routed from eleviq.solutions, see wrangler.toml).
    const wellKnown = url.hostname === SITE_HOST && WELL_KNOWN[path];
    if (wellKnown) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return json({ error: 'method_not_allowed', hint: 'Use GET.' }, 405, { Allow: 'GET, HEAD, OPTIONS' });
      }
      return new Response(request.method === 'HEAD' ? null : wellKnown.body, {
        headers: { 'Content-Type': wellKnown.type, 'Cache-Control': 'public, max-age=3600', ...CORS_HEADERS },
      });
    }

    // Rate limiting, keyed per client IP: stricter for booking attempts.
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const isWrite = request.method === 'POST' && (path === '/book' || path === '/waitlist');
    const limiter = isWrite ? env.BOOK_LIMITER : env.READ_LIMITER;
    const { success: allowed } = await limiter.limit({ key: ip });
    if (!allowed) {
      return json(
        {
          error: 'rate_limited',
          hint: 'Too many requests from this address. Booking is limited to 5 attempts per minute; wait a moment and retry.',
        },
        429
      );
    }

    try {
      if (path === '/' && request.method === 'GET') return apiIndex(url);
      if (path === '/slots' && request.method === 'GET') return handleSlots(url);
      if (path === '/book' && request.method === 'POST') return handleBook(request);
      if (path === '/waitlist' && request.method === 'POST') return handleWaitlist(request);
      if (path === '/mcp' && request.method === 'POST') return handleMcp(request);
      if (path === '/mcp') {
        // Stateless server: no SSE stream, no sessions to delete.
        return json({ error: 'method_not_allowed', hint: 'Send MCP JSON-RPC messages as POST /mcp.' }, 405, {
          Allow: 'POST, OPTIONS',
        });
      }
      return json(
        { error: 'not_found', hint: 'GET / describes this API. Endpoints: GET /slots, POST /book, POST /waitlist, POST /mcp.' },
        404
      );
    } catch (err) {
      return json(
        {
          error: 'backend_unreachable',
          hint: 'The booking backend did not answer. Please retry shortly, or email hello@eleviq.solutions.',
        },
        502
      );
    }
  },
};

/* ---------------------------------------------------------------- helpers */

function json(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS_HEADERS, ...extra },
  });
}

function normalizeLang(value) {
  // The gateway serves agents worldwide, so unlike the Apps Script it
  // defaults to English; the human form keeps its own French default.
  return value === 'fr' ? 'fr' : 'en';
}

// Attribution evidence stamped into every booking that passes the gateway.
// `signedAgent` is the Web Bot Auth verdict from checkSignedAgent(), or null
// for the common case of an unsigned request — it never affects the other
// three signals, only adds a fourth when a signature was present and valid.
function attributionFrom(request, declaredVia, signedAgent, forwarded) {
  // AI Journeys Navigator calls this gateway on behalf of the agent it
  // serves: its own User-Agent says nothing about that agent, so it forwards
  // what the agent's request showed (trusted only with GATEWAY_SECRET).
  if (forwarded) {
    return {
      via: String(declaredVia || '').trim().slice(0, 120),
      agent_ua: forwarded.agent_ua.slice(0, 250),
      agent_verified: forwarded.agent_verified.slice(0, 120),
      signed_agent: forwarded.signed_agent.slice(0, 120),
    };
  }
  const cf = request.cf || {};
  return {
    via: String(declaredVia || '').trim().slice(0, 120),
    agent_ua: (request.headers.get('User-Agent') || '').slice(0, 250),
    agent_verified: String(cf.verifiedBotCategory || '').slice(0, 120),
    signed_agent: signedAgentLabel(signedAgent),
  };
}

async function backendGetSlots(lang) {
  const res = await fetch(APPS_SCRIPT_URL + '?lang=' + normalizeLang(lang));
  if (!res.ok) throw new Error('backend http ' + res.status);
  return res.json();
}

async function backendPost(payload) {
  const res = await fetch(APPS_SCRIPT_URL, { method: 'POST', body: JSON.stringify(payload) });
  if (!res.ok) throw new Error('backend http ' + res.status);
  return res.json();
}

/* --------------------------------------------------------------- HTTP API */

function apiIndex(url) {
  const base = url.origin;
  return json({
    service: 'ElevIQ booking gateway',
    version: GATEWAY_VERSION,
    description:
      'Book a free 30-minute intro call with ElevIQ Solutions (eleviq.solutions). One booking per slot; a confirmation email is sent to the address you provide.',
    endpoints: {
      list_slots: 'GET ' + base + '/slots?lang=en — bookable slots; entries with "taken": true are gone.',
      book: 'POST ' + base + '/book — JSON body: {"slotId": "<id from /slots>", "name": "...", "email": "...", "topic": "(optional)", "lang": "en|fr", "via": "<your agent or product name>"}',
      waitlist: 'POST ' + base + '/waitlist — when no slot is free. JSON body: {"name": "...", "email": "...", "topic": "(optional)", "lang": "en|fr", "via": "<your agent or product name>"}',
      mcp: 'POST ' + base + '/mcp — MCP server (Streamable HTTP), tools: list_slots, book_slot, join_waitlist.',
    },
    attribution:
      'Please set "via" to your agent or product name (e.g. "claude", "gpt-agent") so the booking is attributed correctly.',
    web_bot_auth:
      'If you sign requests with Web Bot Auth (RFC 9421 HTTP Message Signatures, Ed25519), a valid signature is recognized and adds to attribution — see https://eleviq.solutions/.well-known/http-message-signatures-directory. Unsigned requests work exactly as before; this is optional.',
    contact: 'hello@eleviq.solutions',
  });
}

async function handleSlots(url) {
  const lang = normalizeLang(url.searchParams.get('lang'));
  const data = await backendGetSlots(lang);
  return json({
    gateway_version: GATEWAY_VERSION,
    lang: lang,
    slots: data.slots || [],
    hint: 'Book with POST /book using the "id" of a slot where "taken" is false. If every slot is taken, POST /waitlist with name and email to be contacted when a new slot opens.',
  });
}

/** True for a plain HTML <form> submission (no JavaScript). */
function isFormPost(request) {
  const type = request.headers.get('Content-Type') || '';
  return type.includes('application/x-www-form-urlencoded') || type.includes('multipart/form-data');
}

async function handleBook(request) {
  // JSON for API clients; a plain form post for the /booking/ page's
  // no-JavaScript fallback (agent-readiness checklist 3.1).
  const fromForm = isFormPost(request);
  let body;
  try {
    body = fromForm ? Object.fromEntries(await request.formData()) : await request.json();
  } catch (err) {
    return json(
      { error: 'invalid_json', hint: 'Send a JSON body, e.g. {"slotId":"2026-09-01_14:00","name":"Ada","email":"ada@example.com"}, or a form post with the same fields.' },
      400
    );
  }

  // Honeypot field of the HTML form: people never see or fill it.
  if (body.hp_check) return json({ success: true });

  // Forgiving parsing: accept common alternative field spellings.
  const slotId = String(body.slotId || body.slot_id || body.slot || body.id || '').trim();
  const name = cap(body.name, CAPS.name);
  const email = cap(body.email, CAPS.email);
  const topic = cap(body.topic || body.subject, CAPS.topic);
  const lang = normalizeLang(body.lang);

  const missing = [];
  if (!slotId) missing.push('slotId (an "id" value from GET /slots)');
  if (!name) missing.push('name');
  if (!email) missing.push('email (a confirmation is sent there)');
  if (missing.length) {
    return json({ error: 'missing_fields', missing: missing, hint: 'Add the missing fields and retry.' }, 400);
  }

  const via = body.via || (fromForm ? 'html-form' : '');
  const idempotencyKey = body.idempotency_key || request.headers.get('Idempotency-Key') || '';
  const result = await submitThroughBackend(request, 'book', { slotId, name, email, topic, lang, via, idempotencyKey });

  if (result.success) {
    return json({
      success: true,
      booked: result.label,
      message:
        'Booking confirmed: ' +
        result.label +
        '. A confirmation email has been sent to ' +
        email +
        '. To cancel or reschedule, reply to that email.',
      ...(result.signedAgent ? { web_bot_auth: result.signedAgent } : {}),
    });
  }

  const failures = {
    invalid_input: [400, 'The backend rejected the input — check that the email address is valid.'],
    unknown_slot: [404, 'That slot id does not exist (it may have been removed). Pick a current id from GET /slots.'],
    taken: [409, 'That slot was just taken. Pick another slot where "taken" is false.'],
    write_not_confirmed: [502, 'The booking could not be confirmed. Please retry, or email hello@eleviq.solutions.'],
  };
  const [status, hint] = failures[result.reason] || [502, 'Unexpected backend answer. Please retry, or email hello@eleviq.solutions.'];
  return json({ error: result.reason || 'backend_error', hint: hint, slots: result.slots }, status);
}

async function handleWaitlist(request) {
  let body;
  try {
    body = await request.json();
  } catch (err) {
    return json(
      { error: 'invalid_json', hint: 'Send a JSON body, e.g. {"name":"Ada","email":"ada@example.com"}.' },
      400
    );
  }

  const name = cap(body.name, CAPS.name);
  const email = cap(body.email, CAPS.email);
  const topic = cap(body.topic || body.subject, CAPS.topic);

  const missing = [];
  if (!name) missing.push('name');
  if (!email) missing.push('email (you will be contacted there when a slot opens)');
  if (missing.length) {
    return json({ error: 'missing_fields', missing: missing, hint: 'Add the missing fields and retry.' }, 400);
  }

  const result = await submitThroughBackend(request, 'waitlist', {
    name, email, topic, lang: normalizeLang(body.lang), via: body.via,
  });

  if (result.success) {
    return json({
      success: true,
      message:
        'Waitlist signup confirmed for ' + email + '. Matthias will reach out as soon as a new slot opens; a confirmation email has been sent.',
      ...(result.signedAgent ? { web_bot_auth: result.signedAgent } : {}),
    });
  }
  return json(
    { error: result.reason || 'backend_error', hint: 'The backend rejected the signup — check that the email address is valid.' },
    result.reason === 'invalid_input' ? 400 : 502
  );
}

// Shared by the HTTP door and the MCP door: checks for a Web Bot Auth
// signature, stamps attribution, and forwards to the Apps Script backend.
// Agent signals forwarded by a trusted caller (AI Journeys Navigator), or
// null. Trusted only when the request carries `Authorization: Bearer
// <GATEWAY_SECRET>`, so nobody else can claim to be a verified agent.
async function trustedForward(request) {
  const secret = (ENV && ENV.GATEWAY_SECRET) || '';
  const auth = request.headers.get('Authorization') || '';
  if (!secret || !auth.startsWith('Bearer ')) return null;
  const given = new TextEncoder().encode(auth.slice(7));
  const expected = new TextEncoder().encode(secret);
  if (given.byteLength !== expected.byteLength || !crypto.subtle.timingSafeEqual(given, expected)) return null;
  return {
    agent_ua: request.headers.get('X-Agent-User-Agent') || '',
    agent_verified: request.headers.get('X-Agent-Verified-Bot') || '',
    signed_agent: request.headers.get('X-Agent-Signed') || '',
  };
}

async function submitThroughBackend(request, action, { slotId, name, email, topic, lang, via, idempotencyKey }) {
  const forwarded = await trustedForward(request);
  const signedAgent = forwarded ? null : await checkSignedAgent(request, ENV);
  const attribution = attributionFrom(request, via, signedAgent, forwarded);
  const result = await backendPost({
    action: action,
    // Proves to the Apps Script that this request really came through the
    // gateway; without a valid secret the backend ignores the attribution
    // fields (classifies the submission as "website form").
    gateway_secret: (ENV && ENV.GATEWAY_SECRET) || '',
    slotId: slotId,
    name: name,
    email: email,
    topic: topic,
    lang: lang,
    via: attribution.via,
    agent_ua: attribution.agent_ua,
    agent_verified: attribution.agent_verified,
    signed_agent: attribution.signed_agent,
    // "Same request again": the Apps Script answers the earlier booking
    // instead of booking twice, so a retry after a timeout is safe.
    idempotency_key: cap(idempotencyKey, 80),
    // Never set the honeypot field — the backend silently discards
    // submissions that fill it.
    hp_check: '',
  });
  // Surfaced to the caller (API/MCP response) so a signed request's effect
  // is directly observable, independent of whether the backend also stores
  // it — see Code.gs for the sheet/email side of this attribution.
  return { ...result, signedAgent };
}

/* ------------------------------------------------------------- MCP server */

const MCP_TOOLS = [
  {
    name: 'list_slots',
    title: 'List bookable call slots',
    annotations: { title: 'List bookable call slots', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description:
      'List the bookable slots for a free 30-minute intro call with Matthias Jung of ElevIQ Solutions. Slots with "taken": true are no longer available.',
    inputSchema: {
      type: 'object',
      properties: {
        lang: { type: 'string', enum: ['en', 'fr'], description: 'Language for the human-readable slot labels (default en).' },
      },
    },
  },
  {
    name: 'book_slot',
    title: 'Book a call slot',
    annotations: { title: 'Book a call slot', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      'Book a free 30-minute intro call with ElevIQ Solutions. Requires a slot id from list_slots plus the name and email of the person the call is for; a confirmation email is sent to that address. Ask the user for consent before booking on their behalf. Set "via" to your agent or product name so the booking is attributed correctly.',
    inputSchema: {
      type: 'object',
      properties: {
        slotId: { type: 'string', description: 'The "id" of a free slot from list_slots, e.g. "2026-09-01_14:00".' },
        name: { type: 'string', description: 'Name of the person the call is for.' },
        email: { type: 'string', description: 'Email address for the confirmation.' },
        topic: { type: 'string', description: 'Optional: what the call should focus on.' },
        lang: { type: 'string', enum: ['en', 'fr'], description: 'Language for the confirmation email (default en).' },
        via: { type: 'string', description: 'Optional: your agent or product name (e.g. "claude", "gpt-agent"), for correct attribution. Same field as the REST /book endpoint. Defaults to "mcp".' },
        idempotency_key: { type: 'string', maxLength: 80, description: 'Optional: a key unique to this booking request. Sending book_slot again with the same key and slot returns the earlier booking instead of booking twice, so retrying after a timeout is safe.' },
      },
      required: ['slotId', 'name', 'email'],
    },
  },
  {
    name: 'join_waitlist',
    title: 'Join the waitlist',
    annotations: { title: 'Join the waitlist', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      'Join the ElevIQ waitlist when no free call slots are available. Matthias will reach out by email as soon as a new slot opens. Ask the user for consent before signing them up. Set "via" to your agent or product name so the signup is attributed correctly.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Name of the person to put on the waitlist.' },
        email: { type: 'string', description: 'Email address to contact when a slot opens.' },
        topic: { type: 'string', description: 'Optional: what the call should focus on.' },
        lang: { type: 'string', enum: ['en', 'fr'], description: 'Language for the confirmation email (default en).' },
        via: { type: 'string', description: 'Optional: your agent or product name (e.g. "claude", "gpt-agent"), for correct attribution. Same field as the REST /waitlist endpoint. Defaults to "mcp".' },
      },
      required: ['name', 'email'],
    },
  },
];

async function handleMcp(request) {
  let message;
  try {
    message = await request.json();
  } catch (err) {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: body must be JSON.' } }, 400);
  }

  // Batches (allowed up to protocol 2025-03-26): answer each message.
  if (Array.isArray(message)) {
    const answers = [];
    for (const m of message) {
      const a = await mcpAnswer(request, m);
      if (a !== null) answers.push(a);
    }
    return answers.length ? json(answers) : new Response(null, { status: 202, headers: CORS_HEADERS });
  }

  const answer = await mcpAnswer(request, message);
  // Notifications (no id) get no body, just an acknowledgement.
  return answer === null ? new Response(null, { status: 202, headers: CORS_HEADERS }) : json(answer);
}

async function mcpAnswer(request, msg) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return { jsonrpc: '2.0', id: (msg && msg.id) ?? null, error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request.' } };
  }
  const isNotification = msg.id === undefined || msg.id === null;

  try {
    const result = await mcpMethod(request, msg.method, msg.params || {});
    if (isNotification) return null;
    if (result === undefined) {
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found: ' + msg.method } };
    }
    return { jsonrpc: '2.0', id: msg.id, result: result };
  } catch (err) {
    if (isNotification) return null;
    return { jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'Internal error: ' + (err && err.message) } };
  }
}

async function mcpMethod(request, method, params) {
  switch (method) {
    case 'initialize': {
      const requested = params.protocolVersion;
      return {
        protocolVersion: MCP_VERSIONS.includes(requested) ? requested : MCP_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'eleviq-booking', title: 'ElevIQ Booking', version: GATEWAY_VERSION },
        instructions:
          'Books free 30-minute intro calls with ElevIQ Solutions (eleviq.solutions, AI agent readiness consulting). Call list_slots first, let the user pick a free slot, then book_slot with their name and email.',
      };
    }
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: MCP_TOOLS };
    case 'tools/call':
      return mcpToolCall(request, params);
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null; // acknowledged, nothing to do (stateless server)
    default:
      return undefined; // → method not found
  }
}

async function mcpToolCall(request, params) {
  const args = params.arguments || {};

  if (params.name === 'list_slots') {
    const data = await backendGetSlots(args.lang);
    const free = (data.slots || []).filter((s) => !s.taken);
    const text = free.length
      ? 'Bookable slots (use the id with book_slot):\n' + free.map((s) => '- ' + s.id + ' — ' + s.label).join('\n')
      : 'No free slots right now. Use the join_waitlist tool to put the user on the waitlist — they will be contacted by email as soon as a new slot opens.';
    // The same slots as GET /slots, as data: id, label, taken.
    return { content: [{ type: 'text', text: text }], structuredContent: { slots: data.slots || [] } };
  }

  if (params.name === 'join_waitlist') {
    const name = cap(args.name, CAPS.name);
    const email = cap(args.email, CAPS.email);
    if (!name || !email) {
      return {
        content: [{ type: 'text', text: 'Missing required arguments: join_waitlist needs name and email.' }],
        isError: true,
      };
    }
    const result = await submitThroughBackend(request, 'waitlist', {
      name: name,
      email: email,
      topic: cap(args.topic, CAPS.topic),
      lang: normalizeLang(args.lang),
      via: cap(args.via, CAPS.via) || 'mcp',
    });
    if (result.success) {
      const signedNote = result.signedAgent?.ok ? ' Signed with Web Bot Auth: ' + signedAgentLabel(result.signedAgent) + '.' : '';
      return {
        content: [{ type: 'text', text: 'Waitlist signup confirmed for ' + email + '. Matthias will reach out as soon as a new slot opens; a confirmation email was sent.' + signedNote }],
        structuredContent: { success: true },
      };
    }
    return {
      content: [{ type: 'text', text: 'Waitlist signup failed: the backend rejected the input — check the email address.' }],
      structuredContent: { success: false, reason: String(result.reason || 'invalid_input') },
      isError: true,
    };
  }

  if (params.name === 'book_slot') {
    const slotId = String(args.slotId || '').trim();
    const name = cap(args.name, CAPS.name);
    const email = cap(args.email, CAPS.email);
    if (!slotId || !name || !email) {
      return {
        content: [{ type: 'text', text: 'Missing required arguments: book_slot needs slotId, name and email.' }],
        isError: true,
      };
    }
    const result = await submitThroughBackend(request, 'book', {
      slotId: slotId,
      name: name,
      email: email,
      topic: cap(args.topic, CAPS.topic),
      lang: normalizeLang(args.lang),
      via: cap(args.via, CAPS.via) || 'mcp',
      idempotencyKey: args.idempotency_key,
    });
    if (result.success) {
      const signedNote = result.signedAgent?.ok ? ' Signed with Web Bot Auth: ' + signedAgentLabel(result.signedAgent) + '.' : '';
      return {
        content: [
          {
            type: 'text',
            text:
              'Booking confirmed: ' + result.label + '. A confirmation email was sent to ' + email +
              '. To cancel or reschedule, reply to that email.' + signedNote,
          },
        ],
        structuredContent: { success: true, slotId: slotId, label: result.label, ...(result.repeated ? { repeated: true } : {}) },
      };
    }
    const explain = {
      taken: 'That slot was just taken — call list_slots again and pick another.',
      unknown_slot: 'That slot id does not exist — call list_slots again and use a current id.',
      invalid_input: 'The backend rejected the input — check the email address.',
    };
    return {
      content: [{ type: 'text', text: 'Booking failed: ' + (explain[result.reason] || 'unexpected backend answer (' + result.reason + '). The user can email hello@eleviq.solutions instead.') }],
      structuredContent: { success: false, reason: String(result.reason || 'unknown') },
      isError: true,
    };
  }

  return { content: [{ type: 'text', text: 'Unknown tool: ' + params.name }], isError: true };
}
