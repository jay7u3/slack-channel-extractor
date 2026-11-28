/**
 * Client Slack Web API pour l'extraction complète des messages d'un canal,
 * des fils de discussion (threads) et des profils utilisateurs.
 */

import { normalizeTeamUrl } from './slack-url.js';

const MENTION_USER_RE = /<@([UW][A-Z0-9]+)(?:\|[^>]+)?>/g;

export class SlackApiError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   * @param {number|null} status
   */
  constructor(message, code = 'unknown_error', status = null) {
    super(message);
    this.name = 'SlackApiError';
    this.code = code;
    this.status = status;
  }
}

/**
 * Traduit un code d'erreur Slack en message clair en français.
 * @param {string} code
 * @returns {string}
 */
export function formatSlackErrorMessage(code) {
  const map = {
    not_authed:
      "Authentification Slack requise. Rechargez l'onglet Slack ou fournissez un token dans les options avancées.",
    invalid_auth:
      "Session Slack expirée ou token invalide. Rechargez l'onglet Slack ou vérifiez votre token.",
    token_revoked: 'Le token Slack utilisé a été révoqué.',
    token_expired: "Le token de session a expiré. Rechargez l'onglet Slack.",
    channel_not_found:
      'Canal introuvable. Vérifiez que vous avez bien accès à ce canal ou vérifiez son identifiant.',
    not_in_channel: "Vous n'êtes pas membre de ce canal (ou le token bot n'y est pas invité).",
    missing_scope:
      "Permissions insuffisantes sur le token Slack (scopes requis : channels:history, groups:history, im:history, users:read).",
    ratelimited: 'Limite de requêtes Slack atteinte. Réessayez dans quelques instants.',
    account_inactive: 'Le compte associé au token Slack est inactif.',
    is_archived: 'Ce canal est archivé et inaccessible avec ce token.',
    network_error: 'Erreur réseau lors de la communication avec Slack.',
    aborted: 'Extraction annulée par l’utilisateur.'
  };
  return map[code] || `Erreur API Slack (${code}).`;
}

/**
 * Pause interruptible par AbortSignal.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
export function abortableSleep(ms, signal) {
  if (!ms || ms <= 0) {
    if (signal?.aborted) {
      return Promise.reject(new SlackApiError(formatSlackErrorMessage('aborted'), 'aborted'));
    }
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new SlackApiError(formatSlackErrorMessage('aborted'), 'aborted'));
      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      reject(new SlackApiError(formatSlackErrorMessage('aborted'), 'aborted'));
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw new SlackApiError(formatSlackErrorMessage('aborted'), 'aborted');
  }
}

/**
 * Appelle une méthode de l'API Slack avec gestion automatique du format de token,
 * du rate-limiting (HTTP 429 / Retry-After) et des erreurs réseau transitoires.
 *
 * @param {object} config
 * @param {string} config.baseUrl
 * @param {string} config.method
 * @param {string} config.token
 * @param {Record<string, string|number|boolean|undefined|null>} [config.params]
 * @param {typeof fetch} [config.fetchImpl]
 * @param {AbortSignal} [config.signal]
 * @param {number} [config.maxRetries]
 * @param {number} [config.retryBaseDelayMs]
 * @returns {Promise<any>}
 */
export async function callSlackApi({
  baseUrl,
  method,
  token,
  params = {},
  fetchImpl = globalThis.fetch,
  signal,
  maxRetries = 4,
  retryBaseDelayMs = 1000
}) {
  if (!token) {
    throw new SlackApiError(formatSlackErrorMessage('not_authed'), 'not_authed');
  }

  const normalizedBase = normalizeTeamUrl(baseUrl, null);
  const endpoint = `${normalizedBase}api/${method}`;
  const isSessionToken = token.startsWith('xoxc-');

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    throwIfAborted(signal);

    let response;
    try {
      const fetchOptions = {
        method: 'POST',
        signal
      };

      if (isSessionToken) {
        const formData = new FormData();
        formData.append('token', token);
        for (const [key, value] of Object.entries(params)) {
          if (value !== undefined && value !== null && value !== '') {
            formData.append(key, String(value));
          }
        }
        fetchOptions.body = formData;
        fetchOptions.credentials = 'include';
      } else {
        const body = new URLSearchParams();
        for (const [key, value] of Object.entries(params)) {
          if (value !== undefined && value !== null && value !== '') {
            body.append(key, String(value));
          }
        }
        fetchOptions.headers = {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8'
        };
        fetchOptions.body = body.toString();
      }

      response = await fetchImpl(endpoint, fetchOptions);
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') {
        throw new SlackApiError(formatSlackErrorMessage('aborted'), 'aborted');
      }
      if (attempt < maxRetries) {
        await abortableSleep(retryBaseDelayMs * Math.pow(2, attempt), signal);
        continue;
      }
      throw new SlackApiError(
        `${formatSlackErrorMessage('network_error')} (${err?.message || 'inconnu'})`,
        'network_error'
      );
    }

    if (response.status === 429) {
      const retryAfterSec = Number(response.headers?.get?.('Retry-After')) || 3;
      if (attempt < maxRetries) {
        const waitMs = Math.min(Math.max(retryAfterSec, 1), 60) * 1000;
        await abortableSleep(waitMs, signal);
        continue;
      }
      throw new SlackApiError(formatSlackErrorMessage('ratelimited'), 'ratelimited', 429);
    }

    if (response.status >= 500) {
      if (attempt < maxRetries) {
        await abortableSleep(retryBaseDelayMs * Math.pow(2, attempt), signal);
        continue;
      }
      throw new SlackApiError(
        `Erreur serveur Slack (HTTP ${response.status}).`,
        'server_error',
        response.status
      );
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new SlackApiError(
        `Réponse invalide de Slack (HTTP ${response.status}).`,
        'invalid_response',
        response.status
      );
    }

    if (!payload || payload.ok !== true) {
      const code = payload?.error || 'unknown_error';
      if (code === 'ratelimited' && attempt < maxRetries) {
        const retryAfterSec = Number(response.headers?.get?.('Retry-After')) || 3;
        await abortableSleep(Math.min(Math.max(retryAfterSec, 1), 60) * 1000, signal);
        continue;
      }
      throw new SlackApiError(formatSlackErrorMessage(code), code, response.status);
    }

    return payload;
  }

  throw new SlackApiError(formatSlackErrorMessage('unknown_error'), 'unknown_error');
}

/**
 * Convertit une date YYYY-MM-DD en timestamp Unix (secondes).
 * @param {string|null|undefined} dateStr
 * @param {'start'|'end'} boundary
 * @returns {string|undefined}
 */
export function dateInputToSlackTs(dateStr, boundary = 'start') {
  if (!dateStr || typeof dateStr !== 'string') return undefined;
  const trimmed = dateStr.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return undefined;
  const suffix = boundary === 'end' ? 'T23:59:59.999Z' : 'T00:00:00.000Z';
  const ms = Date.parse(`${trimmed}${suffix}`);
  if (Number.isNaN(ms)) return undefined;
  return (ms / 1000).toFixed(6);
}

/**
 * Extrait tous les identifiants utilisateurs référencés dans un ensemble de messages.
 * @param {Array<object>} messages
 * @returns {string[]}
 */
export function collectUserIds(messages) {
  const ids = new Set();
  for (const msg of messages) {
    if (msg.user && typeof msg.user === 'string') {
      ids.add(msg.user);
    }
    if (msg.parent_user_id && typeof msg.parent_user_id === 'string') {
      ids.add(msg.parent_user_id);
    }
    if (typeof msg.text === 'string' && msg.text.includes('<@')) {
      for (const match of msg.text.matchAll(MENTION_USER_RE)) {
        ids.add(match[1]);
      }
    }
  }
  return Array.from(ids);
}

/**
 * Extrait tous les messages d'un canal Slack via l'API Web.
 *
 * @param {object} config
 * @param {string} config.token
 * @param {string} [config.teamUrl]
 * @param {string} config.channelId
 * @param {string|null} [config.fallbackChannelName]
 * @param {string|null} [config.teamId]
 * @param {string|null} [config.teamName]
 * @param {object} [config.options]
 * @param {boolean} [config.options.includeThreads=true]
 * @param {boolean} [config.options.resolveUsers=true]
 * @param {boolean} [config.options.sortOldestFirst=true]
 * @param {string|null} [config.options.dateFrom]
 * @param {string|null} [config.options.dateTo]
 * @param {number|null} [config.options.maxMessages]
 * @param {number} [config.options.pageDelayMs=250]
 * @param {number} [config.options.pageSize=200]
 * @param {(progress: object) => void} [config.onProgress]
 * @param {AbortSignal} [config.signal]
 * @param {typeof fetch} [config.fetchImpl]
 */
export async function extractChannelMessages({
  token,
  teamUrl = 'https://slack.com/',
  channelId,
  fallbackChannelName = null,
  teamId = null,
  teamName = null,
  options = {},
  onProgress = () => {},
  signal,
  fetchImpl = globalThis.fetch
}) {
  if (!channelId) {
    throw new SlackApiError('Identifiant de canal manquant.', 'channel_not_found');
  }

  const {
    includeThreads = true,
    resolveUsers = true,
    sortOldestFirst = true,
    dateFrom = null,
    dateTo = null,
    maxMessages = null,
    pageDelayMs = 250,
    pageSize = 200
  } = options;

  const parsedLimit =
    maxMessages && Number.isFinite(Number(maxMessages)) && Number(maxMessages) > 0
      ? Math.floor(Number(maxMessages))
      : null;

  const oldest = dateInputToSlackTs(dateFrom, 'start');
  const latest = dateInputToSlackTs(dateTo, 'end');

  // 1. Métadonnées du canal (non bloquant si refusé)
  onProgress({
    phase: 'channel_info',
    detail: 'Récupération des informations du canal…',
    messagesFetched: 0,
    threadsFetched: 0,
    threadsTotal: 0,
    usersResolved: 0,
    usersTotal: 0
  });

  const channelMeta = {
    id: channelId,
    name: fallbackChannelName || channelId,
    team_id: teamId,
    team_name: teamName,
    team_url: normalizeTeamUrl(teamUrl, null),
    is_private: null,
    is_im: null,
    is_mpim: null,
    topic: '',
    purpose: ''
  };

  try {
    const infoResp = await callSlackApi({
      baseUrl: teamUrl,
      method: 'conversations.info',
      token,
      params: { channel: channelId },
      fetchImpl,
      signal
    });
    if (infoResp.channel) {
      const ch = infoResp.channel;
      channelMeta.name = ch.name || fallbackChannelName || channelId;
      channelMeta.is_private = Boolean(ch.is_private);
      channelMeta.is_im = Boolean(ch.is_im);
      channelMeta.is_mpim = Boolean(ch.is_mpim);
      channelMeta.topic = ch.topic?.value || '';
      channelMeta.purpose = ch.purpose?.value || '';
    }
  } catch (err) {
    if (err instanceof SlackApiError && ['aborted', 'not_authed', 'invalid_auth', 'token_revoked', 'token_expired'].includes(err.code)) {
      throw err;
    }
    // Non-fatal: continue even if conversations.info is restricted
  }

  // 2. Pagination de conversations.history
  const messageByTs = new Map();
  let cursor = '';
  let pageCount = 0;

  while (true) {
    throwIfAborted(signal);
    pageCount += 1;

    const batchLimit = parsedLimit
      ? Math.min(pageSize, Math.max(1, parsedLimit - messageByTs.size))
      : pageSize;

    const historyResp = await callSlackApi({
      baseUrl: teamUrl,
      method: 'conversations.history',
      token,
      params: {
        channel: channelId,
        limit: batchLimit,
        cursor: cursor || undefined,
        oldest,
        latest,
        inclusive: oldest || latest ? 'true' : undefined
      },
      fetchImpl,
      signal
    });

    const batch = Array.isArray(historyResp.messages) ? historyResp.messages : [];
    for (const msg of batch) {
      if (!msg || !msg.ts) continue;
      if (!messageByTs.has(msg.ts)) {
        messageByTs.set(msg.ts, {
          ...msg,
          is_thread_reply: Boolean(msg.thread_ts && msg.thread_ts !== msg.ts)
        });
      }
      if (parsedLimit && messageByTs.size >= parsedLimit) {
        break;
      }
    }

    onProgress({
      phase: 'history',
      detail: `Récupération des messages (page ${pageCount})…`,
      messagesFetched: messageByTs.size,
      threadsFetched: 0,
      threadsTotal: 0,
      usersResolved: 0,
      usersTotal: 0
    });

    if (parsedLimit && messageByTs.size >= parsedLimit) {
      break;
    }

    const nextCursor = historyResp.response_metadata?.next_cursor || '';
    if (!nextCursor || batch.length === 0) {
      break;
    }

    cursor = nextCursor;
    await abortableSleep(pageDelayMs, signal);
  }

  // 3. Fils de discussion (threads)
  let repliesCount = 0;
  if (includeThreads) {
    const threadParents = Array.from(messageByTs.values()).filter(
      (msg) => Number(msg.reply_count) > 0 && (!msg.thread_ts || msg.thread_ts === msg.ts)
    );

    const threadsTotal = threadParents.length;
    for (let i = 0; i < threadParents.length; i++) {
      throwIfAborted(signal);
      const parent = threadParents[i];
      let replyCursor = '';

      while (true) {
        const repliesResp = await callSlackApi({
          baseUrl: teamUrl,
          method: 'conversations.replies',
          token,
          params: {
            channel: channelId,
            ts: parent.ts,
            limit: pageSize,
            cursor: replyCursor || undefined
          },
          fetchImpl,
          signal
        });

        const replies = Array.isArray(repliesResp.messages) ? repliesResp.messages : [];
        for (const reply of replies) {
          if (!reply || !reply.ts || reply.ts === parent.ts) continue;
          if (!messageByTs.has(reply.ts)) {
            messageByTs.set(reply.ts, {
              ...reply,
              thread_ts: reply.thread_ts || parent.ts,
              is_thread_reply: true
            });
            repliesCount += 1;
          }
        }

        const nextReplyCursor = repliesResp.response_metadata?.next_cursor || '';
        if (!nextReplyCursor || replies.length === 0) {
          break;
        }
        replyCursor = nextReplyCursor;
        await abortableSleep(pageDelayMs, signal);
      }

      onProgress({
        phase: 'threads',
        detail: `Récupération des fils de discussion (${i + 1}/${threadsTotal})…`,
        messagesFetched: messageByTs.size,
        threadsFetched: i + 1,
        threadsTotal,
        usersResolved: 0,
        usersTotal: 0
      });

      if (i < threadParents.length - 1) {
        await abortableSleep(pageDelayMs, signal);
      }
    }
  }

  // 4. Résolution des utilisateurs
  const allRawMessages = Array.from(messageByTs.values());
  const usersMap = new Map();

  if (resolveUsers) {
    const userIds = collectUserIds(allRawMessages);
    const usersTotal = userIds.length;

    for (let i = 0; i < userIds.length; i++) {
      throwIfAborted(signal);
      const userId = userIds[i];

      try {
        const userResp = await callSlackApi({
          baseUrl: teamUrl,
          method: 'users.info',
          token,
          params: { user: userId },
          fetchImpl,
          signal,
          maxRetries: 2
        });

        if (userResp.user) {
          const u = userResp.user;
          const profile = u.profile || {};
          usersMap.set(userId, {
            id: userId,
            name: profile.display_name_normalized || profile.display_name || profile.real_name_normalized || profile.real_name || u.real_name || u.name || userId,
            real_name: profile.real_name || u.real_name || '',
            username: u.name || '',
            email: profile.email || '',
            is_bot: Boolean(u.is_bot)
          });
        }
      } catch (err) {
        if (err instanceof SlackApiError && err.code === 'aborted') {
          throw err;
        }
        // Fallback gracieux si users.info échoue pour un utilisateur
        usersMap.set(userId, {
          id: userId,
          name: userId,
          real_name: '',
          username: '',
          email: '',
          is_bot: false
        });
      }

      onProgress({
        phase: 'users',
        detail: `Résolution des utilisateurs (${i + 1}/${usersTotal})…`,
        messagesFetched: allRawMessages.length,
        threadsFetched: includeThreads ? repliesCount : 0,
        threadsTotal: includeThreads ? repliesCount : 0,
        usersResolved: i + 1,
        usersTotal
      });

      if (i < userIds.length - 1 && pageDelayMs > 0) {
        await abortableSleep(Math.min(pageDelayMs, 120), signal);
      }
    }
  }

  // 5. Tri final
  allRawMessages.sort((a, b) => {
    const diff = Number(a.ts) - Number(b.ts);
    return sortOldestFirst ? diff : -diff;
  });

  onProgress({
    phase: 'formatting',
    detail: 'Préparation du fichier d’export…',
    messagesFetched: allRawMessages.length,
    threadsFetched: repliesCount,
    threadsTotal: repliesCount,
    usersResolved: usersMap.size,
    usersTotal: usersMap.size
  });

  return {
    channel: channelMeta,
    messages: allRawMessages,
    usersMap,
    stats: {
      totalMessages: allRawMessages.length,
      threadReplies: repliesCount,
      usersResolved: usersMap.size,
      pagesFetched: pageCount
    }
  };
}
