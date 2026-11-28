/**
 * Service Worker (Manifest V3) pour Slack Channel Extractor.
 * - Orchestre les extractions API Slack et DOM en arrière-plan
 * - Conserve le dernier résultat en mémoire pour permettre l'export CSV/JSON immédiat
 * - Déclenche le téléchargement via chrome.downloads
 */

import { parseSlackUrl, normalizeTeamUrl } from '../lib/slack-url.js';
import { extractChannelMessages, SlackApiError, formatSlackErrorMessage } from '../lib/slack-api.js';
import {
  normalizeMessages,
  formatAsCsv,
  formatAsJson,
  buildExportFilename,
  utf8ToBase64DataUrl
} from '../lib/formatter.js';
import { finalizeDomMessages } from '../lib/dom-extractor.js';

let currentJob = createIdleJob();
let lastResult = null;
let activeAbortController = null;

function createIdleJob() {
  return {
    status: 'idle',
    mode: 'api',
    tabId: null,
    channel: null,
    options: null,
    progress: {
      phase: '',
      detail: '',
      messagesFetched: 0,
      threadsFetched: 0,
      threadsTotal: 0,
      usersResolved: 0,
      usersTotal: 0
    },
    stats: null,
    error: null,
    startedAt: null,
    finishedAt: null
  };
}

function broadcastState() {
  const payload = {
    type: 'JOB_STATE_UPDATED',
    job: currentJob,
    hasCachedResult: Boolean(lastResult)
  };
  chrome.runtime.sendMessage(payload).catch(() => {
    // Aucun popup ouvert pour recevoir la notification
  });
  chrome.storage.session?.set?.({ lastJobSnapshot: currentJob }).catch(() => {});
}

async function ensureContentScriptAndSend(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    // Injecter le content script si l'onglet Slack était déjà ouvert avant installation
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['src/content/content.js']
    });
    return await chrome.tabs.sendMessage(tabId, message);
  }
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

async function inspectActiveSlackContext() {
  const tab = await getActiveTab();
  if (!tab || !tab.id || !tab.url) {
    return {
      isSlack: false,
      tabId: null,
      channelId: null,
      teamId: null,
      teamName: null,
      teamUrl: 'https://slack.com/',
      channelName: null,
      hasSessionToken: false
    };
  }

  const parsedUrl = parseSlackUrl(tab.url);
  if (!parsedUrl.isSlack) {
    return {
      isSlack: false,
      tabId: tab.id,
      channelId: null,
      teamId: null,
      teamName: null,
      teamUrl: 'https://slack.com/',
      channelName: null,
      hasSessionToken: false
    };
  }

  // Sur app.slack.com, lire le contexte complet depuis le content script
  if (tab.url.startsWith('https://app.slack.com/')) {
    try {
      const resp = await ensureContentScriptAndSend(tab.id, { type: 'GET_SLACK_CONTEXT' });
      if (resp?.ok && resp.context) {
        const ctx = resp.context;
        return {
          isSlack: true,
          tabId: tab.id,
          channelId: ctx.channelId || parsedUrl.channelId,
          teamId: ctx.teamId || parsedUrl.teamId,
          teamName: ctx.teamName || parsedUrl.workspaceDomain || null,
          teamUrl: ctx.teamUrl || normalizeTeamUrl(null, parsedUrl.workspaceDomain),
          channelName: ctx.channelNameFromDom || null,
          hasSessionToken: Boolean(ctx.hasSessionToken)
        };
      }
    } catch {
      // Fallback sur le parsing d'URL seul
    }
  }

  return {
    isSlack: true,
    tabId: tab.id,
    channelId: parsedUrl.channelId,
    teamId: parsedUrl.teamId,
    teamName: parsedUrl.workspaceDomain || null,
    teamUrl: normalizeTeamUrl(null, parsedUrl.workspaceDomain),
    channelName: null,
    hasSessionToken: false
  };
}

/**
 * Construit une implémentation de `fetch` capable de basculer automatiquement
 * vers un proxy dans le content script `app.slack.com` si le fetch direct échoue
 * pour une raison de cookies/origine avec un token `xoxc-`.
 */
function createResilientFetch(tabId, isSessionToken) {
  let preferTabProxy = false;

  async function fetchViaTab(endpoint, fetchOptions) {
    const params = {};
    let token = '';

    if (fetchOptions.body instanceof FormData) {
      for (const [k, v] of fetchOptions.body.entries()) {
        if (k === 'token') token = String(v);
        else params[k] = String(v);
      }
    } else if (typeof fetchOptions.body === 'string') {
      const usp = new URLSearchParams(fetchOptions.body);
      for (const [k, v] of usp.entries()) {
        params[k] = v;
      }
      const auth = fetchOptions.headers?.Authorization || '';
      token = auth.replace(/^Bearer\s+/i, '');
    }

    const proxied = await ensureContentScriptAndSend(tabId, {
      type: 'PROXY_SLACK_API_FETCH',
      payload: {
        endpoint,
        token,
        params,
        isSessionToken
      }
    });

    if (!proxied?.ok) {
      throw new Error(proxied?.error || 'Échec du proxy Slack');
    }

    return {
      status: proxied.status,
      headers: {
        get: (name) => (name.toLowerCase() === 'retry-after' ? proxied.retryAfter : null)
      },
      json: async () => JSON.parse(proxied.bodyText)
    };
  }

  return async function resilientFetch(endpoint, fetchOptions) {
    if (preferTabProxy && tabId) {
      return await fetchViaTab(endpoint, fetchOptions);
    }

    try {
      const response = await fetch(endpoint, fetchOptions);
      if (isSessionToken && tabId && response.ok) {
        const cloned = response.clone();
        try {
          const data = await cloned.json();
          if (data && data.ok === false && (data.error === 'not_authed' || data.error === 'invalid_auth')) {
            preferTabProxy = true;
            return await fetchViaTab(endpoint, fetchOptions);
          }
        } catch {
          // Laisser le flux normal gérer l'erreur JSON
        }
      }
      return response;
    } catch (err) {
      if (isSessionToken && tabId && err?.name !== 'AbortError') {
        preferTabProxy = true;
        return await fetchViaTab(endpoint, fetchOptions);
      }
      throw err;
    }
  };
}

async function triggerDownload(result, format, csvDelimiter = ',') {
  const safeFormat = format === 'csv' ? 'csv' : 'json';
  let content;
  let mimeType;

  if (safeFormat === 'csv') {
    content = formatAsCsv(result.normalizedMessages, {
      delimiter: csvDelimiter === ';' ? ';' : ',',
      includeBom: true
    });
    mimeType = 'text/csv;charset=utf-8';
  } else {
    content = formatAsJson(result.normalizedMessages, {
      exportedAt: result.exportedAt,
      channel: result.channel,
      options: result.options
    });
    mimeType = 'application/json;charset=utf-8';
  }

  const filename = buildExportFilename(
    result.channel?.name,
    result.channel?.id,
    safeFormat,
    new Date()
  );

  const dataUrl = utf8ToBase64DataUrl(content, mimeType);
  const downloadId = await chrome.downloads.download({
    url: dataUrl,
    filename,
    saveAs: false
  });

  return { downloadId, filename };
}

async function runExtractionJob(request) {
  if (currentJob.status === 'running') {
    throw new Error('Une extraction est déjà en cours.');
  }

  const {
    tabId = null,
    mode = 'api',
    format = 'csv',
    csvDelimiter = ',',
    includeThreads = true,
    resolveUsers = true,
    sortOldestFirst = true,
    dateFrom = null,
    dateTo = null,
    maxMessages = null,
    manualChannelId = '',
    manualToken = ''
  } = request;

  // Récupérer le contexte frais depuis l'onglet actif si disponible
  let tabContext = null;
  if (tabId) {
    try {
      const resp = await ensureContentScriptAndSend(tabId, { type: 'GET_SLACK_CONTEXT' });
      if (resp?.ok) tabContext = resp.context;
    } catch {
      // Peut être hors app.slack.com si l'utilisateur utilise un token manuel
    }
  }

  const channelId = (manualChannelId || tabContext?.channelId || '').trim().toUpperCase();
  if (!channelId) {
    throw new Error(
      'Aucun canal Slack détecté. Ouvrez un canal sur app.slack.com ou saisissez un ID de canal dans les options avancées.'
    );
  }

  const token = (manualToken || tabContext?.token || '').trim();
  const teamUrl = tabContext?.teamUrl || 'https://slack.com/';
  const teamId = tabContext?.teamId || null;
  const teamName = tabContext?.teamName || null;
  const fallbackChannelName = tabContext?.channelNameFromDom || channelId;

  if (mode === 'api' && !token) {
    throw new Error(
      'Token de session Slack introuvable. Rechargez l’onglet Slack, saisissez un token dans les options avancées, ou utilisez le mode « Scroll DOM ».'
    );
  }

  activeAbortController = new AbortController();
  const signal = activeAbortController.signal;

  currentJob = {
    status: 'running',
    mode,
    tabId,
    channel: {
      id: channelId,
      name: fallbackChannelName,
      team_id: teamId,
      team_name: teamName,
      team_url: teamUrl
    },
    options: {
      format,
      csvDelimiter,
      includeThreads,
      resolveUsers,
      sortOldestFirst,
      dateFrom: dateFrom || null,
      dateTo: dateTo || null,
      maxMessages: maxMessages ? Number(maxMessages) : null
    },
    progress: {
      phase: 'starting',
      detail: 'Démarrage de l’extraction…',
      messagesFetched: 0,
      threadsFetched: 0,
      threadsTotal: 0,
      usersResolved: 0,
      usersTotal: 0
    },
    stats: null,
    error: null,
    startedAt: new Date().toISOString(),
    finishedAt: null
  };
  broadcastState();

  try {
    let channelMeta = currentJob.channel;
    let normalizedMessages = [];
    let stats = {};

    if (mode === 'dom') {
      if (!tabId) {
        throw new Error('Le mode Scroll DOM nécessite un onglet Slack actif.');
      }

      const domResp = await ensureContentScriptAndSend(tabId, {
        type: 'START_DOM_EXTRACTION',
        options: { dateFrom, dateTo, maxMessages }
      });

      if (!domResp?.ok) {
        const err = new Error(domResp?.error || 'Erreur lors de l’extraction DOM.');
        err.code = domResp?.code || 'dom_error';
        throw err;
      }

      const finalized = finalizeDomMessages(domResp.messages, {
        dateFrom,
        dateTo,
        maxMessages,
        sortOldestFirst
      });

      normalizedMessages = normalizeMessages(finalized, {
        usersMap: new Map(),
        channelId,
        teamUrl,
        resolveMentions: false
      });

      stats = {
        totalMessages: normalizedMessages.length,
        threadReplies: 0,
        usersResolved: 0,
        pagesFetched: 0
      };
    } else {
      const fetchImpl = createResilientFetch(tabId, token.startsWith('xoxc-'));
      const extracted = await extractChannelMessages({
        token,
        teamUrl,
        channelId,
        fallbackChannelName,
        teamId,
        teamName,
        options: {
          includeThreads,
          resolveUsers,
          sortOldestFirst,
          dateFrom,
          dateTo,
          maxMessages
        },
        onProgress: (progress) => {
          currentJob.progress = progress;
          broadcastState();
        },
        signal,
        fetchImpl
      });

      channelMeta = extracted.channel;
      normalizedMessages = normalizeMessages(extracted.messages, {
        usersMap: extracted.usersMap,
        channelId: channelMeta.id,
        teamUrl: channelMeta.team_url || teamUrl,
        resolveMentions: true
      });
      stats = extracted.stats;
    }

    const exportedAt = new Date().toISOString();
    lastResult = {
      channel: channelMeta,
      options: currentJob.options,
      normalizedMessages,
      exportedAt
    };

    const downloadInfo = await triggerDownload(lastResult, format, csvDelimiter);

    currentJob = {
      ...currentJob,
      status: 'completed',
      channel: channelMeta,
      stats: {
        ...stats,
        lastFilename: downloadInfo.filename
      },
      progress: {
        ...currentJob.progress,
        phase: 'done',
        detail: `Terminé ! Fichier téléchargé : ${downloadInfo.filename}`,
        messagesFetched: normalizedMessages.length
      },
      finishedAt: new Date().toISOString()
    };
    broadcastState();
  } catch (err) {
    const isAborted =
      (err instanceof SlackApiError && err.code === 'aborted') ||
      err?.code === 'aborted' ||
      signal.aborted;

    currentJob = {
      ...currentJob,
      status: isAborted ? 'cancelled' : 'error',
      error: isAborted
        ? formatSlackErrorMessage('aborted')
        : err?.message || 'Erreur inconnue pendant l’extraction.',
      finishedAt: new Date().toISOString()
    };
    broadcastState();
  } finally {
    activeAbortController = null;
  }
}

async function cancelActiveExtraction() {
  if (activeAbortController) {
    activeAbortController.abort();
  }
  if (currentJob.status === 'running' && currentJob.mode === 'dom' && currentJob.tabId) {
    chrome.tabs.sendMessage(currentJob.tabId, { type: 'CANCEL_DOM_EXTRACTION' }).catch(() => {});
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === 'DOM_EXTRACTION_PROGRESS') {
    if (currentJob.status === 'running' && message.progress) {
      currentJob.progress = message.progress;
      broadcastState();
    }
    return false;
  }

  if (message.type === 'GET_ACTIVE_SLACK_CONTEXT') {
    inspectActiveSlackContext()
      .then((context) => sendResponse({ ok: true, context }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Erreur détection Slack' }));
    return true;
  }

  if (message.type === 'GET_JOB_STATE') {
    sendResponse({
      ok: true,
      job: currentJob,
      hasCachedResult: Boolean(lastResult),
      cachedChannel: lastResult?.channel || null,
      cachedCount: lastResult?.normalizedMessages?.length || 0
    });
    return false;
  }

  if (message.type === 'START_EXTRACTION') {
    runExtractionJob(message.payload || {}).catch((err) => {
      currentJob = {
        ...currentJob,
        status: 'error',
        error: err?.message || 'Impossible de démarrer l’extraction.',
        finishedAt: new Date().toISOString()
      };
      broadcastState();
    });
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'CANCEL_EXTRACTION') {
    cancelActiveExtraction()
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === 'DOWNLOAD_CACHED_EXPORT') {
    if (!lastResult) {
      sendResponse({ ok: false, error: 'Aucun export récent en mémoire.' });
      return false;
    }
    const { format = 'json', csvDelimiter = ',' } = message.payload || {};
    triggerDownload(lastResult, format, csvDelimiter)
      .then((info) => sendResponse({ ok: true, ...info }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Erreur téléchargement' }));
    return true;
  }

  if (message.type === 'RESET_JOB_STATE') {
    if (currentJob.status !== 'running') {
      currentJob = createIdleJob();
      broadcastState();
    }
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
