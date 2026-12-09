/**
 * ElevIQ booking backend.
 * Deploy as a Web App (Execute as: Me, Access: Anyone) bound to a Sheet
 * with three tabs: "Slots", "Bookings", "Waitlist". A fourth tab,
 * "ScopeRequests", is created automatically on first use if missing.
 *
 * Slots tab columns:   Date (YYYY-MM-DD) | Time (HH:MM) | Active (TRUE/FALSE)
 * Bookings tab columns (appended by this script):
 *   Timestamp | SlotID | Name | Email | Topic | Via | Agent UA | Verified Bot
 * The last three are attribution fields stamped by the booking gateway
 * (Cloudflare Worker) when an AI agent books; they stay empty for
 * bookings made through the human form on the website.
 * Waitlist tab columns (appended by this script):
 *   Timestamp | Name | Email | Topic | Via | Agent UA | Verified Bot
 * ScopeRequests tab columns (appended by this script): Timestamp | Name | Company | Email | Website | Use Case | Offer | Lang
 *   | Via | Agent UA | Verified Bot | Signed Agent | Idempotency key
 *   The last five are stamped by AI Journeys Navigator (journeys.eleviq.solutions,
 *   journey "scope-request"); they stay empty for requests from the human form.
 * Quarantine tab (created on first use): Timestamp | Action | Reason | Name | Company | Email | Website | Text | Offer | Lang
 *   Submissions that look like spam land here instead, and no email is sent
 *   for them. See spamReason().
 *
 * MailErrors tab (created on first use): Timestamp | To | Subject | Error
 *   An email that fails (e.g. daily MailApp quota used up) is logged here
 *   instead of failing the request: the row is already saved, so the
 *   visitor still gets success and you follow up by hand.
 *
 * Volume brake (see checkVolume): at most ADDRESS_CAP accepted submissions
 * per email address per 6 hours, and above BRAKE_PER_HOUR accepted
 * submissions in a clock hour (Script Property, default 10) no email is
 * sent — each skipped email is logged to MailErrors and one alert goes to
 * NOTIFY_EMAIL per hour. Rows are still saved.
 *
 * Scope requests send no confirmation to the submitter at all.
 *
 * Confirmation emails to the submitter never repeat what they typed (name,
 * topic, use case, attribution): the form was abused as a spam relay, with
 * the lure in the name field and the victim's address in the email field.
 *
 * A slot's ID is Date_Time, e.g. "2025-09-23_14:00". One booking per slot.
 *
 * getSlots() only returns slots dated after tomorrow (today and tomorrow
 * are excluded as too short-notice), capped to the first MAX_SLOTS of those
 * remaining. MAX_SLOTS is a Script Property (default 6 when unset).
 *
 * Bilingual: every request (GET query string or POST body) may carry
 * lang=en|fr. Defaults to 'fr' when absent, to match the original
 * French-only behavior of this script.
 */

const NOTIFY_EMAIL = 'matthias.jung@eleviq.solutions';
const SENDER_NAME = 'Matthias — ElevIQ';

const DEFAULT_SIGNATURE_EN = 'Matthias Jung, Founder & CTO\n' +
  'Eleviq\n' +
  'E-Mail: matthias.jung@eleviq.solutions\n' +
  'Tel: +33 6 27 58 86 14\n' +
  'Website: https://eleviq.solutions\n' +
  'LinkedIn: https://www.linkedin.com/in/jungmatthias/';
const DEFAULT_SIGNATURE_FR = 'Matthias Jung, Fondateur & CTO\n' +
  'Eleviq\n' +
  'E-Mail : matthias.jung@eleviq.solutions\n' +
  'Tél : +33 6 27 58 86 14\n' +
  'Site web : https://eleviq.solutions\n' +
  'LinkedIn : https://www.linkedin.com/in/jungmatthias/';

// Reads SIGNATURE_EN / SIGNATURE_FR from Script Properties (Project Settings
// → Script Properties) so the signature can be edited without a redeploy.
// Falls back to the hardcoded defaults above when a property isn't set.
// Script Properties values are plain text, so literal "\n" is converted to
// a real newline.
function getSignature(lang) {
  var key = lang === 'en' ? 'SIGNATURE_EN' : 'SIGNATURE_FR';
  var fallback = lang === 'en' ? DEFAULT_SIGNATURE_EN : DEFAULT_SIGNATURE_FR;
  var value = PropertiesService.getScriptProperties().getProperty(key);
  return value ? value.replace(/\\n/g, '\n') : fallback;
}

// Bump this string with each code change. Lets anyone confirm which version
// is actually live via a plain GET, without touching the Sheet or sending mail.
const CODE_VERSION = '2026-12-09-scope-idempotency';

// Length caps for user-supplied text (it ends up in the sheet and in
// emails). Applied here as well as in the gateway, so direct callers
// are capped too.
function cap(value, max) {
  return String(value || '').trim().slice(0, max);
}

const DAY_NAMES = {
  fr: ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'],
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
};
const MONTH_NAMES = {
  fr: ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
};

function normalizeLang(value) {
  return value === 'en' ? 'en' : 'fr';
}

function doGet(e) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const lang = normalizeLang(e.parameter && e.parameter.lang);
  return jsonResponse({ version: CODE_VERSION, slots: getSlots(ss, lang) });
}

function doPost(e) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const contentType = (e.postData && e.postData.type) || '';
  let body;

  // A real, non-JS <form> submission (agent-readiness checklist item 3.1's
  // fallback path — see agent-readiness-technical-checklist.md) arrives as
  // application/x-www-form-urlencoded (or multipart/form-data), which Apps
  // Script parses into e.parameter for us. The JS-driven AJAX clients
  // (scope-form, booking-form, waitlist-form) send a JSON string body with
  // no explicit Content-Type header, which the Fetch spec defaults to
  // text/plain — anything not a form submission falls through to JSON.parse.
  if (contentType.indexOf('application/x-www-form-urlencoded') !== -1 || contentType.indexOf('multipart/form-data') !== -1) {
    body = e.parameter;
  } else {
    try {
      body = JSON.parse(e.postData.contents);
    } catch (err) {
      return jsonResponse({ success: false, reason: 'bad_request' });
    }
  }

  const lang = normalizeLang(body.lang);

  // Honeypot: bots fill every field, real users never see or fill this one.
  if (body.hp_check) {
    return jsonResponse({ success: true });
  }

  // Attribution integrity: the booking gateway proves itself with a shared
  // secret (Script Property GATEWAY_SECRET). Requests without a valid
  // secret — the human form, or anyone calling this URL directly — get
  // their attribution fields blanked, so agent attribution can't be forged.
  // While the property is not set, attribution is accepted as-is.
  const expectedSecret = PropertiesService.getScriptProperties().getProperty('GATEWAY_SECRET');
  if (expectedSecret && body.gateway_secret !== expectedSecret) {
    body.via = '';
    body.agent_ua = '';
    body.agent_verified = '';
    body.signed_agent = '';
  }

  if (body.action === 'book') {
    return jsonResponse(bookSlot(ss, body, lang));
  }
  if (body.action === 'waitlist') {
    return jsonResponse(addToWaitlist(ss, body, lang));
  }
  if (body.action === 'request_scope') {
    return jsonResponse(requestScope(ss, body, lang));
  }
  return jsonResponse({ success: false, reason: 'unknown_action' });
}

// Reads MAX_SLOTS from Script Properties (Project Settings → Script
// Properties) so the number of slots shown/bookable can be tuned without a
// redeploy. Falls back to 6 when unset or invalid.
function getMaxSlots() {
  const raw = PropertiesService.getScriptProperties().getProperty('MAX_SLOTS');
  const n = parseInt(raw, 10);
  return n > 0 ? n : 6;
}

// Slots dated today or tomorrow are excluded, to keep a minimum lead time
// for preparation ahead of a call.
function isTomorrowOrEarlier(dateStr) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const parts = dateStr.split('-').map(Number);
  const slotDate = new Date(parts[0], parts[1] - 1, parts[2]);
  return slotDate <= tomorrow;
}

function getSlots(ss, lang) {
  const slotsSheet = ss.getSheetByName('Slots');
  const bookingsSheet = ss.getSheetByName('Bookings');

  const takenIds = {};
  const bookingsData = bookingsSheet.getDataRange().getValues();
  for (let i = 1; i < bookingsData.length; i++) {
    const slotId = bookingsData[i][1];
    if (slotId) takenIds[slotId] = true;
  }

  const slotsData = slotsSheet.getDataRange().getValues();
  const slots = [];
  for (let i = 1; i < slotsData.length; i++) {
    const [date, time, active] = slotsData[i];
    if (!date || !time || active === false || active === 'FALSE') continue;
    const dateStr = formatDate(date);
    if (isTomorrowOrEarlier(dateStr)) continue;
    const timeStr = formatTime(time);
    const id = dateStr + '_' + timeStr;
    slots.push({
      id: id,
      date: dateStr,
      time: timeStr,
      label: formatLabel(dateStr, timeStr, lang),
      taken: !!takenIds[id]
    });
  }
  return slots.slice(0, getMaxSlots());
}

// Column J (index 9) of the Bookings sheet holds the idempotency key.
// Returns the success answer of the earlier booking, or null.
function findBookingByKey(ss, slotId, key, lang) {
  const rows = ss.getSheetByName('Bookings').getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (rows[i][1] === slotId && rows[i][9] === key) {
      const slots = getSlots(ss, lang);
      const slot = slots.filter(function (s) { return s.id === slotId; })[0];
      return { success: true, label: slot ? slot.label : slotId, slots: slots, repeated: true };
    }
  }
  return null;
}

function bookSlot(ss, body, lang) {
  const name = cap(body.name, 120);
  const email = cap(body.email, 200);
  const topic = cap(body.topic, 500);
  const slotId = cap(body.slotId, 50);

  // Attribution fields, present only when the booking gateway forwarded
  // the request on behalf of an AI agent. `signedAgent` is cryptographic
  // (Web Bot Auth, RFC 9421) rather than heuristic — see the gateway's
  // src/verify.js and the agent-readiness checklist item 4.1.
  const via = cap(body.via, 120);
  const agentUa = cap(body.agent_ua, 250);
  const agentVerified = cap(body.agent_verified, 120);
  const signedAgent = cap(body.signed_agent, 120);

  // Idempotency key, sent by AI Journeys Navigator (journeys.eleviq.solutions):
  // "<journey ref>:<step>". The same key asking for the same slot again is a
  // retry of a booking that already went through (e.g. after a timeout): answer
  // success again, without a second row or email. Checked before the spam and
  // volume checks, so a retry never counts as a second request.
  const idempotencyKey = cap(body.idempotency_key, 80);

  if (!name || !email || !slotId || !isValidEmail(email)) {
    return { success: false, reason: 'invalid_input' };
  }
  if (idempotencyKey) {
    const earlier = findBookingByKey(ss, slotId, idempotencyKey, lang);
    if (earlier) return earlier;
  }
  const bookSpam = spamReason({ name: name, email: email, text: topic });
  if (bookSpam) {
    quarantine(ss, 'book', bookSpam, { name: name, email: email, text: topic }, lang);
    return { success: false, reason: 'invalid_input' };
  }
  if (checkVolume(email)) {
    quarantine(ss, 'book', 'repeat_address', { name: name, email: email, text: topic }, lang);
    return { success: false, reason: 'too_many_requests' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const slots = getSlots(ss, lang);
    const slot = slots.filter(function (s) { return s.id === slotId; })[0];
    if (!slot) return { success: false, reason: 'unknown_slot', slots: slots };
    if (slot.taken) return { success: false, reason: 'taken', slots: slots };

    ss.getSheetByName('Bookings').appendRow([new Date(), slotId, name, email, topic, via, agentUa, agentVerified, signedAgent, idempotencyKey]);
    SpreadsheetApp.flush();

    const confirmedSlots = getSlots(ss, lang);
    const confirmedSlot = confirmedSlots.filter(function (s) { return s.id === slotId; })[0];
    if (!confirmedSlot || !confirmedSlot.taken) {
      return { success: false, reason: 'write_not_confirmed', slots: confirmedSlots };
    }

    sendBookingEmails(slot, name, email, topic, lang, attributionLabel(via, agentUa, agentVerified, signedAgent, lang));

    return { success: true, label: slot.label, slots: confirmedSlots };
  } finally {
    lock.releaseLock();
  }
}

function addToWaitlist(ss, body, lang) {
  const name = cap(body.name, 120);
  const email = cap(body.email, 200);
  const topic = cap(body.topic, 500);

  // Attribution, stamped by the booking gateway for agent signups.
  const via = cap(body.via, 120);
  const agentUa = cap(body.agent_ua, 250);
  const agentVerified = cap(body.agent_verified, 120);
  const signedAgent = cap(body.signed_agent, 120);
  const viaLabel = attributionLabel(via, agentUa, agentVerified, signedAgent, lang);

  if (!name || !email || !isValidEmail(email)) {
    return { success: false, reason: 'invalid_input' };
  }
  const waitSpam = spamReason({ name: name, email: email, text: topic });
  if (waitSpam) {
    quarantine(ss, 'waitlist', waitSpam, { name: name, email: email, text: topic }, lang);
    return { success: true };
  }
  if (checkVolume(email)) {
    quarantine(ss, 'waitlist', 'repeat_address', { name: name, email: email, text: topic }, lang);
    return { success: true };
  }

  ss.getSheetByName('Waitlist').appendRow([new Date(), name, email, topic, via, agentUa, agentVerified, signedAgent]);

  if (lang === 'en') {
    sendMail({
      to: NOTIFY_EMAIL,
      name: SENDER_NAME,
      subject: 'ElevIQ waitlist signup: ' + name,
      body: 'New waitlist signup.\n\nName: ' + name + '\nEmail: ' + email + '\nTopic: ' + (topic || '—') +
        '\nSigned up via: ' + viaLabel
    });

    sendMail({
      to: email,
      name: SENDER_NAME,
      subject: 'ElevIQ — you\'re on the waitlist',
      body: 'Hi,\n\n' +
        'Thanks for your interest! All free slots are full right now, ' +
        'but I\'ve added you to the waitlist and will reach out as soon as a new slot opens up.\n\n' +
        'Talk soon,\n' + getSignature('en')
    });
  } else {
    sendMail({
      to: NOTIFY_EMAIL,
      name: SENDER_NAME,
      subject: 'Liste d\'attente ElevIQ : ' + name,
      body: 'Nouvelle inscription en liste d\'attente.\n\nNom : ' + name + '\nEmail : ' + email + '\nSujet : ' + (topic || '—') +
        '\nInscription via : ' + viaLabel
    });

    sendMail({
      to: email,
      name: SENDER_NAME,
      subject: 'ElevIQ — vous êtes sur la liste d\'attente',
      body: 'Bonjour,\n\n' +
        'Merci pour votre intérêt ! Tous les créneaux gratuits sont complets pour le moment, ' +
        'mais je vous ai ajouté(e) à la liste d\'attente et je vous recontacterai dès qu\'un nouveau créneau se libère.\n\n' +
        'À très bientôt,\n' + getSignature('fr')
    });
  }

  return { success: true };
}

// Column M (index 12) of the ScopeRequests sheet holds the idempotency key.
function findScopeRequestByKey(ss, key) {
  const sheet = ss.getSheetByName('ScopeRequests');
  if (!sheet) return false;
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (rows[i][12] === key) return true;
  }
  return false;
}

function requestScope(ss, body, lang) {
  const name = cap(body.name, 120);
  const company = cap(body.company, 120);
  const email = cap(body.email, 200);
  const website = cap(body.website, 200);
  const useCase = cap(body.useCase, 1000);
  const offer = cap(body.offer, 120);

  // Attribution and idempotency key, sent by AI Journeys Navigator
  // (journey "scope-request"); attribution is blanked in doPost unless the
  // caller proves itself with GATEWAY_SECRET. The same key again is a retry
  // of a request that already went through (e.g. after a timeout): answer
  // success again, without a second row or email. Checked before the spam
  // and volume checks, so a retry never counts as a second request.
  const via = cap(body.via, 120);
  const agentUa = cap(body.agent_ua, 250);
  const agentVerified = cap(body.agent_verified, 120);
  const signedAgent = cap(body.signed_agent, 120);
  const idempotencyKey = cap(body.idempotency_key, 80);

  if (!name || !email || !useCase || !isValidEmail(email)) {
    return { success: false, reason: 'invalid_input' };
  }
  if (idempotencyKey && findScopeRequestByKey(ss, idempotencyKey)) {
    return { success: true, repeated: true };
  }
  const fields = { name: name, company: company, email: email, website: website, text: useCase, offer: offer, minTextLength: 10 };
  const scopeSpam = spamReason(fields);
  if (scopeSpam) {
    // Silent success: the bot learns nothing; the request is kept for review.
    quarantine(ss, 'request_scope', scopeSpam, fields, lang);
    return { success: true };
  }
  if (checkVolume(email)) {
    quarantine(ss, 'request_scope', 'repeat_address', fields, lang);
    return { success: true };
  }

  getOrCreateScopeRequestsSheet(ss).appendRow(
    [new Date(), name, company, email, website, useCase, offer, lang, via, agentUa, agentVerified, signedAgent, idempotencyKey]
  );

  sendScopeRequestEmails(name, company, email, website, useCase, offer, lang, attributionLabel(via, agentUa, agentVerified, signedAgent, 'en'));

  return { success: true };
}

function getOrCreateScopeRequestsSheet(ss) {
  let sheet = ss.getSheetByName('ScopeRequests');
  if (!sheet) {
    sheet = ss.insertSheet('ScopeRequests');
    sheet.appendRow(['Timestamp', 'Name', 'Company', 'Email', 'Website', 'Use Case', 'Offer', 'Lang', 'Via', 'Agent UA', 'Verified Bot', 'Signed Agent', 'Idempotency key']);
  }
  return sheet;
}

// Notifies Matthias only. No confirmation goes to the submitter: the page
// already confirms, and an email to an address anyone can type in is what
// made the form useful as a spam relay.
function sendScopeRequestEmails(name, company, email, website, useCase, offer, lang, viaLabel) {
  sendMail({
    to: NOTIFY_EMAIL,
    name: SENDER_NAME,
    subject: 'Scope request: ' + name + (offer ? ' — ' + offer : ''),
    body: 'New scope & pricing request.\n\n' +
      'Offer: ' + (offer || '—') + '\n' +
      'Name: ' + name + '\n' +
      'Company: ' + (company || '—') + '\n' +
      'Email: ' + email + '\n' +
      'Website: ' + (website || '—') + '\n' +
      'Via: ' + viaLabel + '\n' +
      'Use case: ' + useCase
  });

}

// Human-readable attribution line for the notification/confirmation emails,
// e.g. "AI agent (declared: claude · verified bot: AI Assistant · signed:
// ChatGPT (OpenAI))" or "website form" when no gateway attribution is
// present. `signedAgent` is cryptographic (Web Bot Auth) rather than
// heuristic — listed last because it's the strongest signal, worth reading
// last so it isn't lost among the others.
function attributionLabel(via, agentUa, agentVerified, signedAgent, lang) {
  if (!via && !agentUa && !agentVerified && !signedAgent) {
    return lang === 'en' ? 'website form' : 'formulaire du site';
  }
  const parts = [];
  if (via) parts.push((lang === 'en' ? 'declared: ' : 'déclaré : ') + via);
  if (agentVerified) parts.push((lang === 'en' ? 'verified bot: ' : 'bot vérifié : ') + agentVerified);
  if (!via && !agentVerified && agentUa) parts.push('UA: ' + agentUa);
  if (signedAgent) parts.push((lang === 'en' ? 'signed: ' : 'signé : ') + signedAgent);
  const label = lang === 'en' ? 'AI agent' : 'agent IA';
  return parts.length ? label + ' (' + parts.join(' · ') + ')' : label;
}

function sendBookingEmails(slot, name, email, topic, lang, viaLabel) {
  if (lang === 'en') {
    sendMail({
      to: NOTIFY_EMAIL,
      name: SENDER_NAME,
      subject: 'New booking: ' + slot.label,
      body: 'Name: ' + name + '\nEmail: ' + email + '\nTopic: ' + (topic || '—') + '\nSlot: ' + slot.label +
        '\nBooked via: ' + viaLabel
    });

    sendMail({
      to: email,
      name: SENDER_NAME,
      subject: 'Your ElevIQ slot is confirmed — ' + slot.label,
      body: 'Hi,\n\n' +
        'Your free 30-minute slot with Matthias (ElevIQ) is confirmed:\n\n' +
        slot.label + '\n\n' +
        'I\'ll send connection details ahead of the call. ' +
        'If you need to cancel or reschedule, just reply to this email.\n\n' +
        'Talk soon,\n' + getSignature('en')
    });
  } else {
    sendMail({
      to: NOTIFY_EMAIL,
      name: SENDER_NAME,
      subject: 'Nouvelle réservation : ' + slot.label,
      body: 'Nom : ' + name + '\nEmail : ' + email + '\nSujet : ' + (topic || '—') + '\nCréneau : ' + slot.label +
        '\nRéservé via : ' + viaLabel
    });

    sendMail({
      to: email,
      name: SENDER_NAME,
      subject: 'Confirmation de votre créneau ElevIQ — ' + slot.label,
      body: 'Bonjour,\n\n' +
        'Votre créneau gratuit de 30 minutes avec Matthias (ElevIQ) est confirmé :\n\n' +
        slot.label + '\n\n' +
        'Je vous enverrai les détails de connexion avant le rendez-vous. ' +
        'Si vous devez annuler ou déplacer ce créneau, répondez simplement à cet email.\n\n' +
        'À bientôt,\n' + getSignature('fr')
    });
  }
}

// Spam checks. Returns a short reason when a submission looks like spam,
// or '' when it looks fine. Kept narrow so real requests never trip it.
const LINK_IN_NAME = /https?:|:\/\/|www\.|@/i;
const SHORTENERS = /\b(share\.google|bit\.ly|tinyurl\.com|t\.me|goo\.gl|cutt\.ly|rb\.gy|is\.gd|t\.co)\//i;
const WEBSITE_FORMAT = /^(https?:\/\/)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(:\d+)?(\/\S*)?$/i;

function spamReason(f) {
  if (LINK_IN_NAME.test(f.name)) return 'link_in_name';
  if (f.company && LINK_IN_NAME.test(f.company)) return 'link_in_company';
  if (f.website && !WEBSITE_FORMAT.test(f.website)) return 'bad_website';
  if (f.text && SHORTENERS.test(f.text)) return 'shortener_link';
  const n = f.name.toLowerCase();
  if ([f.company, f.website, f.text].some(function (v) { return v && v.toLowerCase() === n; })) {
    return 'repeated_fields';
  }
  if (f.minTextLength && f.text.length < f.minTextLength) return 'text_too_short';
  return '';
}

function quarantine(ss, action, reason, f, lang) {
  let sheet = ss.getSheetByName('Quarantine');
  if (!sheet) {
    sheet = ss.insertSheet('Quarantine');
    sheet.appendRow(['Timestamp', 'Action', 'Reason', 'Name', 'Company', 'Email', 'Website', 'Text', 'Offer', 'Lang']);
  }
  sheet.appendRow([new Date(), action, reason, f.name, f.company || '', f.email, f.website || '', f.text || '', f.offer || '', lang]);
}

// Sends one email; never throws. A failure is logged to the MailErrors tab
// so a saved booking/request isn't reported to the visitor as an error.
// While the volume brake is on, it logs instead of sending.
function sendMail(options) {
  if (mailBrakeOn) {
    logMailError(options, 'skipped: volume brake');
    return;
  }
  try {
    MailApp.sendEmail(options);
  } catch (err) {
    logMailError(options, String(err && err.message || err));
  }
}

function logMailError(options, error) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sheet = ss.getSheetByName('MailErrors');
    if (!sheet) {
      sheet = ss.insertSheet('MailErrors');
      sheet.appendRow(['Timestamp', 'To', 'Subject', 'Error']);
    }
    sheet.appendRow([new Date(), options.to, options.subject, error]);
  } catch (logErr) {
    console.error('Mail error could not be logged', error, logErr);
  }
}

// Volume brake. Counters live in CacheService (max lifetime 6 h, not
// atomic: approximate is enough here). Returns true when this address has
// already submitted ADDRESS_CAP times in the window; otherwise counts the
// submission towards the hour and turns mailBrakeOn on above the limit.
const ADDRESS_CAP = 2;
const ADDRESS_WINDOW_SECONDS = 6 * 60 * 60;
let mailBrakeOn = false;

function getBrakePerHour() {
  const n = parseInt(PropertiesService.getScriptProperties().getProperty('BRAKE_PER_HOUR'), 10);
  return n > 0 ? n : 10;
}

function checkVolume(email) {
  const cache = CacheService.getScriptCache();
  const addrKey = 'addr:' + email.toLowerCase();
  const addrCount = parseInt(cache.get(addrKey) || '0', 10) + 1;
  cache.put(addrKey, String(addrCount), ADDRESS_WINDOW_SECONDS);
  if (addrCount > ADDRESS_CAP) return true;

  const hour = Utilities.formatDate(new Date(), 'UTC', 'yyyyMMddHH');
  const volKey = 'vol:' + hour;
  const volCount = parseInt(cache.get(volKey) || '0', 10) + 1;
  cache.put(volKey, String(volCount), 3600);
  if (volCount > getBrakePerHour()) {
    mailBrakeOn = true;
    const alertKey = 'alert:' + hour;
    if (!cache.get(alertKey)) {
      cache.put(alertKey, '1', 3600);
      try {
        MailApp.sendEmail({
          to: NOTIFY_EMAIL,
          name: SENDER_NAME,
          subject: 'ElevIQ forms: volume brake on',
          body: 'More than ' + getBrakePerHour() + ' form submissions this hour (UTC ' + hour + '). ' +
            'Emails are paused until the hour ends; submissions are still saved, skipped emails are listed in the MailErrors tab. ' +
            'Check the sheet for a spam run.'
        });
      } catch (err) {
        logMailError({ to: NOTIFY_EMAIL, subject: 'volume brake alert' }, String(err && err.message || err));
      }
    }
  }
  return false;
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function formatDate(value) {
  if (value instanceof Date) {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  return String(value).trim();
}

function formatTime(value) {
  if (value instanceof Date) {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), 'HH:mm');
  }
  return String(value).trim();
}

function formatLabel(dateStr, timeStr, lang) {
  const parts = dateStr.split('-').map(Number);
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  const dayName = DAY_NAMES[lang][d.getDay()];
  const monthName = MONTH_NAMES[lang][d.getMonth()];

  if (lang === 'en') {
    return capitalize(dayName) + ', ' + capitalize(monthName) + ' ' + d.getDate() + ' — ' + timeStr;
  }
  const hourLabel = timeStr.replace(':', 'h');
  return capitalize(dayName) + ' ' + d.getDate() + ' ' + monthName + ' — ' + hourLabel;
}

function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
