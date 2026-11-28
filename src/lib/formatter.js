/**
 * Normalisation des messages Slack et export aux formats CSV (RFC 4180) et JSON.
 */

import { buildPermalink } from './slack-url.js';

export const EXTRACTOR_VERSION = '1.0.0';

export const CSV_COLUMNS = [
  'ts',
  'date_iso',
  'date_local',
  'user_id',
  'user_name',
  'user_email',
  'text',
  'is_thread_reply',
  'thread_ts',
  'reply_count',
  'subtype',
  'reactions',
  'files',
  'edited',
  'permalink'
];

/**
 * Convertit un timestamp Slack (`1700000000.123456`) en date ISO-8601 UTC.
 * @param {string|number} ts
 * @returns {string}
 */
export function slackTsToIso(ts) {
  const num = Number(ts);
  if (!Number.isFinite(num) || num <= 0) return '';
  return new Date(Math.round(num * 1000)).toISOString();
}

/**
 * Convertit un timestamp Slack en date lisible `YYYY-MM-DD HH:mm:ss` (heure locale).
 * @param {string|number} ts
 * @returns {string}
 */
export function slackTsToLocal(ts) {
  const num = Number(ts);
  if (!Number.isFinite(num) || num <= 0) return '';
  const d = new Date(Math.round(num * 1000));
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * Résout les mentions, liens et entités HTML du mrkdwn Slack en texte lisible.
 * @param {string} text
 * @param {Map<string, object>} [usersMap]
 * @returns {string}
 */
export function resolveSlackText(text, usersMap = new Map()) {
  if (!text || typeof text !== 'string') return '';

  let result = text;

  // Mentions utilisateurs <@U12345> ou <@U12345|nom>
  result = result.replace(/<@([UW][A-Z0-9]+)(?:\|([^>]+))?>/g, (_, userId, fallbackLabel) => {
    const resolved = usersMap instanceof Map ? usersMap.get(userId) : usersMap?.[userId];
    const display = resolved?.name || fallbackLabel || userId;
    return `@${display}`;
  });

  // Mentions canaux <#C12345|general> ou <#C12345>
  result = result.replace(/<#([CDG][A-Z0-9]+)(?:\|([^>]+))?>/g, (_, chId, chName) => {
    return chName ? `#${chName}` : `#${chId}`;
  });

  // Mentions spéciales <!here>, <!channel>, <!everyone>, <!subteam^ID|@team>
  result = result.replace(/<!(here|channel|everyone)(?:\|[^>]+)?>/g, (_, key) => `@${key}`);
  result = result.replace(/<!subteam\^[A-Z0-9]+(?:\|([^>]+))?>/g, (_, label) => label || '@group');

  // Liens <https://example.com|Libellé> ou <https://example.com> ou <mailto:...|...>
  result = result.replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/g, (_, url, label) => {
    return label === url ? url : `${label} (${url})`;
  });
  result = result.replace(/<(https?:\/\/[^>]+)>/g, '$1');
  result = result.replace(/<mailto:([^|>]+)(?:\|([^>]+))?>/g, (_, email) => email);

  // Entités HTML Slack
  result = result
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');

  return result;
}

/**
 * Normalise un tableau de messages bruts Slack (API ou DOM) en enregistrements structurés.
 * @param {Array<object>} rawMessages
 * @param {object} [context]
 * @param {Map<string, object>|Record<string, object>} [context.usersMap]
 * @param {string|null} [context.channelId]
 * @param {string|null} [context.teamUrl]
 * @param {boolean} [context.resolveMentions=true]
 * @returns {Array<object>}
 */
export function normalizeMessages(rawMessages, context = {}) {
  const {
    usersMap = new Map(),
    channelId = null,
    teamUrl = 'https://slack.com/',
    resolveMentions = true
  } = context;

  const lookupUser = (id) => {
    if (!id) return null;
    if (usersMap instanceof Map) return usersMap.get(id) || null;
    return usersMap?.[id] || null;
  };

  return (rawMessages || []).map((msg) => {
    const userId = msg.user || msg.bot_id || '';
    const userInfo = lookupUser(msg.user);
    const userName =
      userInfo?.name ||
      msg.user_name ||
      msg.username ||
      msg.bot_profile?.name ||
      userId;
    const userEmail = userInfo?.email || '';

    const rawText = typeof msg.text === 'string' ? msg.text : '';
    const text = resolveMentions ? resolveSlackText(rawText, usersMap) : rawText;

    const reactions = Array.isArray(msg.reactions)
      ? msg.reactions.map((r) => ({
          name: r.name || '',
          count: Number(r.count) || 0,
          users: Array.isArray(r.users) ? r.users : []
        }))
      : [];

    const files = Array.isArray(msg.files)
      ? msg.files.map((f) => ({
          id: f.id || '',
          name: f.name || f.title || 'fichier',
          mimetype: f.mimetype || '',
          size: Number(f.size) || 0,
          url: f.url_private || f.permalink || f.url || ''
        }))
      : [];

    const isThreadReply = Boolean(
      msg.is_thread_reply || (msg.thread_ts && msg.ts && msg.thread_ts !== msg.ts)
    );

    const permalink = msg.permalink || buildPermalink(teamUrl, channelId, msg.ts);

    return {
      ts: String(msg.ts || ''),
      date_iso: msg.date_iso || slackTsToIso(msg.ts),
      date_local: msg.date_local || slackTsToLocal(msg.ts),
      user_id: userId,
      user_name: userName,
      user_email: userEmail,
      text,
      raw_text: rawText,
      is_thread_reply: isThreadReply,
      thread_ts: msg.thread_ts ? String(msg.thread_ts) : '',
      reply_count: Number(msg.reply_count) || 0,
      subtype: msg.subtype || '',
      reactions,
      files,
      edited: Boolean(msg.edited),
      permalink
    };
  });
}

/**
 * Échappe une cellule CSV selon la norme RFC 4180.
 * @param {any} value
 * @param {string} delimiter
 * @returns {string}
 */
export function escapeCsvCell(value, delimiter = ',') {
  const str = value === null || value === undefined ? '' : String(value);
  const needsQuotes =
    str.includes(delimiter) ||
    str.includes('"') ||
    str.includes('\n') ||
    str.includes('\r');
  if (!needsQuotes) return str;
  return `"${str.replace(/"/g, '""')}"`;
}

function summarizeReactions(reactions) {
  if (!Array.isArray(reactions) || reactions.length === 0) return '';
  return reactions.map((r) => `${r.name} (${r.count})`).join('; ');
}

function summarizeFiles(files) {
  if (!Array.isArray(files) || files.length === 0) return '';
  return files
    .map((f) => (f.url ? `${f.name} (${f.url})` : f.name))
    .join('; ');
}

/**
 * Sérialise les messages normalisés au format CSV (RFC 4180 + BOM UTF-8 optionnel pour Excel).
 * @param {Array<object>} normalizedMessages
 * @param {object} [options]
 * @param {string} [options.delimiter=',']
 * @param {boolean} [options.includeBom=true]
 * @returns {string}
 */
export function formatAsCsv(normalizedMessages, options = {}) {
  const { delimiter = ',', includeBom = true } = options;
  const header = CSV_COLUMNS.map((col) => escapeCsvCell(col, delimiter)).join(delimiter);

  const rows = (normalizedMessages || []).map((msg) => {
    const values = [
      msg.ts,
      msg.date_iso,
      msg.date_local,
      msg.user_id,
      msg.user_name,
      msg.user_email,
      msg.text,
      msg.is_thread_reply ? 'true' : 'false',
      msg.thread_ts,
      msg.reply_count,
      msg.subtype,
      summarizeReactions(msg.reactions),
      summarizeFiles(msg.files),
      msg.edited ? 'true' : 'false',
      msg.permalink
    ];
    return values.map((v) => escapeCsvCell(v, delimiter)).join(delimiter);
  });

  const csvBody = [header, ...rows].join('\r\n');
  return includeBom ? `\uFEFF${csvBody}` : csvBody;
}

/**
 * Sérialise les messages normalisés au format JSON structuré.
 * @param {Array<object>} normalizedMessages
 * @param {object} [metadata]
 * @returns {string}
 */
export function formatAsJson(normalizedMessages, metadata = {}) {
  const payload = {
    exported_at: metadata.exportedAt || new Date().toISOString(),
    extractor_version: EXTRACTOR_VERSION,
    channel: metadata.channel || {},
    options: metadata.options || {},
    message_count: (normalizedMessages || []).length,
    messages: normalizedMessages || []
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Génère un nom de fichier propre et sûr pour le téléchargement.
 * @param {string|null} channelName
 * @param {string|null} channelId
 * @param {'csv'|'json'} format
 * @param {Date} [now]
 * @returns {string}
 */
export function buildExportFilename(channelName, channelId, format = 'json', now = new Date()) {
  const rawName = (channelName || channelId || 'canal')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

  const safeName = rawName || 'canal';
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}`;
  const ext = format === 'csv' ? 'csv' : 'json';
  return `slack-${safeName}-${stamp}.${ext}`;
}

/**
 * Encode une chaîne UTF-8 en Data URL Base64 de manière sûre pour les gros fichiers
 * (sans dépassement de pile dans un Service Worker Manifest V3).
 * @param {string} content
 * @param {string} mimeType
 * @returns {string}
 */
export function utf8ToBase64DataUrl(content, mimeType = 'text/plain;charset=utf-8') {
  const bytes = new TextEncoder().encode(content);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, slice);
  }
  const base64 = btoa(binary);
  return `data:${mimeType};base64,${base64}`;
}
