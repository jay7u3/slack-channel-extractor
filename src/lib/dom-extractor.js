/**
 * Helpers purs pour l'extraction en mode secours (DOM scroll) :
 * déduplication, filtrage par date et tri des messages collectés dans le DOM Slack.
 */

import { dateInputToSlackTs } from './slack-api.js';

/**
 * Fusionne et déduplique des messages collectés dans le DOM par clé unique (`ts`).
 * Conserve la version la plus riche (ex: celle ayant un auteur ou un texte plus complet).
 *
 * @param {Array<object>} existing
 * @param {Array<object>} incoming
 * @returns {Array<object>}
 */
export function mergeDomMessages(existing, incoming) {
  const map = new Map();

  for (const item of existing || []) {
    if (!item || !item.ts) continue;
    map.set(String(item.ts), item);
  }

  for (const item of incoming || []) {
    if (!item || !item.ts) continue;
    const key = String(item.ts);
    const prev = map.get(key);
    if (!prev) {
      map.set(key, item);
    } else {
      map.set(key, {
        ...prev,
        ...item,
        user_name: item.user_name || prev.user_name || '',
        text: item.text && item.text.length >= (prev.text || '').length ? item.text : prev.text,
        reactions: item.reactions?.length ? item.reactions : prev.reactions || [],
        files: item.files?.length ? item.files : prev.files || []
      });
    }
  }

  return Array.from(map.values());
}

/**
 * Filtre et trie les messages collectés dans le DOM selon la plage de dates,
 * la limite maximale et l'ordre de tri.
 *
 * @param {Array<object>} messages
 * @param {object} [options]
 * @param {string|null} [options.dateFrom]
 * @param {string|null} [options.dateTo]
 * @param {number|null} [options.maxMessages]
 * @param {boolean} [options.sortOldestFirst=true]
 * @returns {Array<object>}
 */
export function finalizeDomMessages(messages, options = {}) {
  const {
    dateFrom = null,
    dateTo = null,
    maxMessages = null,
    sortOldestFirst = true
  } = options;

  const minTs = dateFrom ? Number(dateInputToSlackTs(dateFrom, 'start')) : null;
  const maxTs = dateTo ? Number(dateInputToSlackTs(dateTo, 'end')) : null;

  let filtered = (messages || []).filter((msg) => {
    const tsNum = Number(msg.ts);
    if (!Number.isFinite(tsNum) || tsNum <= 0) return false;
    if (minTs !== null && tsNum < minTs) return false;
    if (maxTs !== null && tsNum > maxTs) return false;
    return true;
  });

  // Toujours trier du plus récent au plus ancien pour appliquer maxMessages de manière cohérente avec l'API
  filtered.sort((a, b) => Number(b.ts) - Number(a.ts));

  const parsedLimit =
    maxMessages && Number.isFinite(Number(maxMessages)) && Number(maxMessages) > 0
      ? Math.floor(Number(maxMessages))
      : null;

  if (parsedLimit && filtered.length > parsedLimit) {
    filtered = filtered.slice(0, parsedLimit);
  }

  if (sortOldestFirst) {
    filtered.sort((a, b) => Number(a.ts) - Number(b.ts));
  }

  return filtered;
}
