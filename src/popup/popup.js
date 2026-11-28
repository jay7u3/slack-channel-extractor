/**
 * Logique du popup Slack Channel Extractor.
 */

const STORAGE_KEY = 'slackExtractorPrefs';

const els = {
  statusBadge: document.getElementById('statusBadge'),
  contextDetected: document.getElementById('contextDetected'),
  contextEmpty: document.getElementById('contextEmpty'),
  channelNameText: document.getElementById('channelNameText'),
  channelIdText: document.getElementById('channelIdText'),
  workspaceNameText: document.getElementById('workspaceNameText'),
  authStatusText: document.getElementById('authStatusText'),
  btnFormatCsv: document.getElementById('btnFormatCsv'),
  btnFormatJson: document.getElementById('btnFormatJson'),
  csvOptionsRow: document.getElementById('csvOptionsRow'),
  csvDelimiter: document.getElementById('csvDelimiter'),
  optIncludeThreads: document.getElementById('optIncludeThreads'),
  optResolveUsers: document.getElementById('optResolveUsers'),
  optSortOldest: document.getElementById('optSortOldest'),
  optDateFrom: document.getElementById('optDateFrom'),
  optDateTo: document.getElementById('optDateTo'),
  optMode: document.getElementById('optMode'),
  optMaxMessages: document.getElementById('optMaxMessages'),
  optManualChannel: document.getElementById('optManualChannel'),
  optManualToken: document.getElementById('optManualToken'),
  progressPanel: document.getElementById('progressPanel'),
  progressDetail: document.getElementById('progressDetail'),
  progressBarFill: document.getElementById('progressBarFill'),
  statMessages: document.getElementById('statMessages'),
  statThreads: document.getElementById('statThreads'),
  statUsers: document.getElementById('statUsers'),
  btnCancel: document.getElementById('btnCancel'),
  resultPanel: document.getElementById('resultPanel'),
  resultTitle: document.getElementById('resultTitle'),
  resultSummary: document.getElementById('resultSummary'),
  btnDismissResult: document.getElementById('btnDismissResult'),
  btnRedownloadCsv: document.getElementById('btnRedownloadCsv'),
  btnRedownloadJson: document.getElementById('btnRedownloadJson'),
  errorPanel: document.getElementById('errorPanel'),
  errorTitle: document.getElementById('errorTitle'),
  errorMessage: document.getElementById('errorMessage'),
  btnDismissError: document.getElementById('btnDismissError'),
  btnExtract: document.getElementById('btnExtract')
};

let activeContext = null;
let selectedFormat = 'csv';
let currentJobStatus = 'idle';

function setFormat(format) {
  selectedFormat = format === 'json' ? 'json' : 'csv';
  els.btnFormatCsv.classList.toggle('active', selectedFormat === 'csv');
  els.btnFormatJson.classList.toggle('active', selectedFormat === 'json');
  els.csvOptionsRow.classList.toggle('hidden', selectedFormat !== 'csv');
  savePreferences();
}

function savePreferences() {
  const prefs = {
    format: selectedFormat,
    csvDelimiter: els.csvDelimiter.value,
    includeThreads: els.optIncludeThreads.checked,
    resolveUsers: els.optResolveUsers.checked,
    sortOldestFirst: els.optSortOldest.checked,
    mode: els.optMode.value
  };
  chrome.storage.local.set({ [STORAGE_KEY]: prefs }).catch(() => {});
}

async function loadPreferences() {
  try {
    const data = await chrome.storage.local.get(STORAGE_KEY);
    const prefs = data?.[STORAGE_KEY];
    if (!prefs) return;
    if (prefs.format) setFormat(prefs.format);
    if (prefs.csvDelimiter) els.csvDelimiter.value = prefs.csvDelimiter;
    if (typeof prefs.includeThreads === 'boolean') els.optIncludeThreads.checked = prefs.includeThreads;
    if (typeof prefs.resolveUsers === 'boolean') els.optResolveUsers.checked = prefs.resolveUsers;
    if (typeof prefs.sortOldestFirst === 'boolean') els.optSortOldest.checked = prefs.sortOldestFirst;
    if (prefs.mode) els.optMode.value = prefs.mode;
  } catch {
    // ignore
  }
}

function updateExtractButtonState() {
  const manualChannel = els.optManualChannel.value.trim();
  const hasChannel = Boolean(activeContext?.channelId || manualChannel);
  const isRunning = currentJobStatus === 'running';
  els.btnExtract.disabled = isRunning || !hasChannel;
  els.btnExtract.textContent = isRunning
    ? 'Extraction en cours…'
    : `Extraire et télécharger (${selectedFormat.toUpperCase()})`;
}

function renderContext(ctx) {
  activeContext = ctx;

  if (ctx?.isSlack && ctx?.channelId) {
    els.contextDetected.classList.remove('hidden');
    els.contextEmpty.classList.add('hidden');
    els.channelNameText.textContent = ctx.channelName || ctx.channelId;
    els.channelIdText.textContent = ctx.channelId;
    els.workspaceNameText.textContent = ctx.teamName || 'Workspace Slack';

    if (ctx.hasSessionToken) {
      els.authStatusText.textContent = 'Session Slack prête';
      els.authStatusText.className = 'auth-ok';
      els.statusBadge.textContent = 'Connecté';
      els.statusBadge.className = 'badge badge-ok';
    } else {
      els.authStatusText.textContent = 'Token non détecté (mode DOM dispo)';
      els.authStatusText.className = 'auth-warn';
      els.statusBadge.textContent = 'Mode secours';
      els.statusBadge.className = 'badge badge-warn';
    }
  } else {
    els.contextDetected.classList.add('hidden');
    els.contextEmpty.classList.remove('hidden');
    els.statusBadge.textContent = ctx?.isSlack ? 'Choisir un canal' : 'Hors Slack';
    els.statusBadge.className = 'badge badge-neutral';
  }

  updateExtractButtonState();
}

function renderJobState(job, hasCachedResult) {
  if (!job) return;
  currentJobStatus = job.status || 'idle';

  els.progressPanel.classList.add('hidden');
  els.resultPanel.classList.add('hidden');
  els.errorPanel.classList.add('hidden');

  if (job.status === 'running') {
    els.progressPanel.classList.remove('hidden');
    const p = job.progress || {};
    els.progressDetail.textContent = p.detail || 'Extraction en cours…';
    els.statMessages.textContent = String(p.messagesFetched || 0);
    els.statThreads.textContent = p.threadsTotal
      ? `${p.threadsFetched || 0}/${p.threadsTotal}`
      : String(p.threadsFetched || 0);
    els.statUsers.textContent = p.usersTotal
      ? `${p.usersResolved || 0}/${p.usersTotal}`
      : String(p.usersResolved || 0);

    // Barre déterminée pendant la résolution des threads/utilisateurs, indéterminée sinon
    if (p.phase === 'threads' && p.threadsTotal > 0) {
      els.progressBarFill.classList.remove('indeterminate');
      els.progressBarFill.style.width = `${Math.max(8, Math.round((p.threadsFetched / p.threadsTotal) * 100))}%`;
    } else if (p.phase === 'users' && p.usersTotal > 0) {
      els.progressBarFill.classList.remove('indeterminate');
      els.progressBarFill.style.width = `${Math.max(8, Math.round((p.usersResolved / p.usersTotal) * 100))}%`;
    } else {
      els.progressBarFill.classList.add('indeterminate');
      els.progressBarFill.style.width = '35%';
    }
  } else if (job.status === 'completed') {
    els.resultPanel.classList.remove('hidden');
    const stats = job.stats || {};
    const channelLabel = job.channel?.name ? `#${job.channel.name}` : job.channel?.id || 'canal';
    const total = stats.totalMessages ?? 0;
    const replies = stats.threadReplies ?? 0;
    const repliesPart = replies > 0 ? ` (dont ${replies} réponses de fils)` : '';
    els.resultTitle.textContent = `Extraction terminée — ${channelLabel}`;
    els.resultSummary.textContent = `${total} message${total > 1 ? 's' : ''} extrait${total > 1 ? 's' : ''}${repliesPart}.`;
    els.btnRedownloadCsv.disabled = !hasCachedResult;
    els.btnRedownloadJson.disabled = !hasCachedResult;
  } else if (job.status === 'error' || job.status === 'cancelled') {
    els.errorPanel.classList.remove('hidden');
    els.errorTitle.textContent = job.status === 'cancelled' ? 'Extraction annulée' : 'Erreur d’extraction';
    els.errorMessage.textContent = job.error || 'Une erreur est survenue.';
  }

  updateExtractButtonState();
}

async function startExtraction() {
  const dateFrom = els.optDateFrom.value || null;
  const dateTo = els.optDateTo.value || null;

  if (dateFrom && dateTo && dateFrom > dateTo) {
    renderJobState(
      {
        status: 'error',
        error: 'La date de début doit être antérieure ou égale à la date de fin.'
      },
      false
    );
    return;
  }

  const payload = {
    tabId: activeContext?.tabId || null,
    mode: els.optMode.value,
    format: selectedFormat,
    csvDelimiter: els.csvDelimiter.value,
    includeThreads: els.optIncludeThreads.checked,
    resolveUsers: els.optResolveUsers.checked,
    sortOldestFirst: els.optSortOldest.checked,
    dateFrom,
    dateTo,
    maxMessages: els.optMaxMessages.value ? Number(els.optMaxMessages.value) : null,
    manualChannelId: els.optManualChannel.value.trim(),
    manualToken: els.optManualToken.value.trim()
  };

  await chrome.runtime.sendMessage({ type: 'START_EXTRACTION', payload });
}

async function redownload(format) {
  const resp = await chrome.runtime.sendMessage({
    type: 'DOWNLOAD_CACHED_EXPORT',
    payload: {
      format,
      csvDelimiter: els.csvDelimiter.value
    }
  });
  if (!resp?.ok) {
    renderJobState({ status: 'error', error: resp?.error || 'Impossible de télécharger le fichier.' }, false);
  }
}

function bindEvents() {
  els.btnFormatCsv.addEventListener('click', () => {
    setFormat('csv');
    updateExtractButtonState();
  });
  els.btnFormatJson.addEventListener('click', () => {
    setFormat('json');
    updateExtractButtonState();
  });

  [els.csvDelimiter, els.optIncludeThreads, els.optResolveUsers, els.optSortOldest, els.optMode].forEach((el) => {
    el.addEventListener('change', savePreferences);
  });

  els.optManualChannel.addEventListener('input', updateExtractButtonState);
  els.btnExtract.addEventListener('click', startExtraction);

  els.btnCancel.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'CANCEL_EXTRACTION' }).catch(() => {});
  });

  els.btnRedownloadCsv.addEventListener('click', () => redownload('csv'));
  els.btnRedownloadJson.addEventListener('click', () => redownload('json'));

  const resetJob = () => {
    chrome.runtime.sendMessage({ type: 'RESET_JOB_STATE' }).catch(() => {});
  };
  els.btnDismissResult.addEventListener('click', resetJob);
  els.btnDismissError.addEventListener('click', resetJob);

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'JOB_STATE_UPDATED') {
      renderJobState(message.job, message.hasCachedResult);
    }
  });
}

async function init() {
  bindEvents();
  await loadPreferences();

  const [ctxResp, stateResp] = await Promise.all([
    chrome.runtime.sendMessage({ type: 'GET_ACTIVE_SLACK_CONTEXT' }).catch(() => null),
    chrome.runtime.sendMessage({ type: 'GET_JOB_STATE' }).catch(() => null)
  ]);

  if (ctxResp?.ok) {
    renderContext(ctxResp.context);
  } else {
    renderContext({ isSlack: false });
  }

  if (stateResp?.ok) {
    renderJobState(stateResp.job, stateResp.hasCachedResult);
  }
}

init();
