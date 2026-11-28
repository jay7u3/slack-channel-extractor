/**
 * Content script injecté sur https://app.slack.com/*
 * - Détecte le canal actif, le workspace et le token de session depuis localStorage
 * - Sert de proxy réseau de secours avec l'origine app.slack.com si nécessaire
 * - Implémente le mode d'extraction de secours par défilement du DOM
 */
(() => {
  if (window.__slackChannelExtractorLoaded) {
    return;
  }
  window.__slackChannelExtractorLoaded = true;

  let domCancelRequested = false;

  const SLACK_CLIENT_RE = /^\/client\/([TE][A-Z0-9]+)\/([CDG][A-Z0-9]+)/i;
  const SLACK_ARCHIVE_RE = /\/archives\/([CDG][A-Z0-9]+)\/p(\d{10,})/i;

  function parsePermalinkTs(raw) {
    if (!raw) return null;
    const cleaned = String(raw).replace(/^p/i, '').trim();
    if (/^\d+\.\d+$/.test(cleaned)) return cleaned;
    if (/^\d{16}$/.test(cleaned)) return `${cleaned.slice(0, 10)}.${cleaned.slice(10)}`;
    if (/^\d{10}$/.test(cleaned)) return `${cleaned}.000000`;
    return null;
  }

  function parseCurrentUrl() {
    const pathname = window.location.pathname || '';
    const clientMatch = pathname.match(SLACK_CLIENT_RE);
    if (clientMatch) {
      return {
        teamId: clientMatch[1].toUpperCase(),
        channelId: clientMatch[2].toUpperCase()
      };
    }
    const archiveMatch = pathname.match(/^\/archives\/([CDG][A-Z0-9]+)/i);
    if (archiveMatch) {
      return {
        teamId: null,
        channelId: archiveMatch[1].toUpperCase()
      };
    }
    return { teamId: null, channelId: null };
  }

  function normalizeTeamUrl(url, domain) {
    if (url && typeof url === 'string') {
      try {
        const parsed = new URL(url);
        if (parsed.protocol === 'https:' && parsed.hostname.endsWith('.slack.com')) {
          return `${parsed.origin}/`;
        }
      } catch {
        // ignore
      }
    }
    if (domain && /^[a-z0-9-]+$/i.test(domain.trim())) {
      return `https://${domain.trim().toLowerCase()}.slack.com/`;
    }
    return 'https://slack.com/';
  }

  function readSessionFromLocalStorage(targetTeamId) {
    const candidateKeys = ['localConfig_v2', 'localConfig_v3'];
    try {
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && /localConfig/i.test(k) && !candidateKeys.includes(k)) {
          candidateKeys.push(k);
        }
      }
    } catch {
      // localStorage inaccessible
    }

    const normalizedTarget = targetTeamId ? String(targetTeamId).toUpperCase() : null;

    for (const key of candidateKeys) {
      let raw;
      try {
        raw = window.localStorage.getItem(key);
      } catch {
        continue;
      }
      if (!raw) continue;

      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        continue;
      }

      const teams = parsed && typeof parsed === 'object' ? parsed.teams : null;
      if (!teams || typeof teams !== 'object') continue;

      const entries = Object.values(teams).filter(
        (t) => t && typeof t === 'object' && typeof t.token === 'string' && t.token.length > 0
      );
      if (entries.length === 0) continue;

      let selected = null;
      if (normalizedTarget) {
        selected =
          entries.find((t) => String(t.id || '').toUpperCase() === normalizedTarget) ||
          entries.find((t) => String(t.enterprise_id || '').toUpperCase() === normalizedTarget);
      }
      if (!selected && parsed.lastActiveTeamId) {
        const lastId = String(parsed.lastActiveTeamId).toUpperCase();
        selected = entries.find((t) => String(t.id || '').toUpperCase() === lastId) || null;
      }
      if (!selected) {
        selected = entries[0];
      }

      if (selected) {
        return {
          token: selected.token,
          teamId: selected.id || normalizedTarget || null,
          teamName: selected.name || selected.domain || null,
          teamUrl: normalizeTeamUrl(selected.url, selected.domain)
        };
      }
    }

    return {
      token: null,
      teamId: normalizedTarget,
      teamName: null,
      teamUrl: 'https://slack.com/'
    };
  }

  function detectChannelNameFromDom() {
    const selectors = [
      '[data-qa="channel_name"]',
      '[data-qa="channel-header-title"]',
      'button[data-qa="channel_header_title_button"]',
      '.p-view_header__channel_title',
      '[data-qa="im_name"]'
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      const text = el?.textContent?.trim();
      if (text) {
        return text.replace(/^#+\s*/, '').trim();
      }
    }

    // Fallback depuis document.title ("general (Canal) - MonEquipe - Slack")
    const title = (document.title || '').trim();
    if (title && title.toLowerCase().includes('slack')) {
      const firstPart = title.split(' - ')[0]?.trim() || '';
      const cleaned = firstPart
        .replace(/\s*\((Channel|Canal|DM|Direct Message)\)\s*$/i, '')
        .replace(/^#+\s*/, '')
        .trim();
      if (cleaned && cleaned.toLowerCase() !== 'slack') {
        return cleaned;
      }
    }
    return null;
  }

  function getSlackContext() {
    const { teamId: urlTeamId, channelId } = parseCurrentUrl();
    const session = readSessionFromLocalStorage(urlTeamId);
    const channelNameFromDom = detectChannelNameFromDom();

    return {
      isSlack: true,
      url: window.location.href,
      teamId: urlTeamId || session.teamId,
      channelId,
      channelNameFromDom,
      teamName: session.teamName,
      teamUrl: session.teamUrl,
      hasSessionToken: Boolean(session.token),
      token: session.token
    };
  }

  async function proxySlackApiFetch({ endpoint, token, params, isSessionToken }) {
    const fetchOptions = { method: 'POST' };
    if (isSessionToken) {
      const formData = new FormData();
      formData.append('token', token);
      for (const [key, value] of Object.entries(params || {})) {
        if (value !== undefined && value !== null && value !== '') {
          formData.append(key, String(value));
        }
      }
      fetchOptions.body = formData;
      fetchOptions.credentials = 'include';
    } else {
      const body = new URLSearchParams();
      for (const [key, value] of Object.entries(params || {})) {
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

    const response = await fetch(endpoint, fetchOptions);
    const bodyText = await response.text();
    const retryAfter = response.headers.get('Retry-After');
    return {
      status: response.status,
      retryAfter,
      bodyText
    };
  }

  function findMessageScrollContainer() {
    const candidates = [
      document.querySelector('[data-qa="slack_kit_list"].c-virtual_list__scroll_container'),
      document.querySelector('[data-qa="message_pane"] .c-virtual_list__scroll_container'),
      document.querySelector('.c-virtual_list__scroll_container[role="list"]'),
      document.querySelector('[data-qa="slack_kit_list"]')
    ].filter(Boolean);

    for (const el of candidates) {
      if (el.scrollHeight >= el.clientHeight && el.clientHeight > 100) {
        return el;
      }
      const parentScroll = el.closest('.c-scrollbar__hider') || el.parentElement;
      if (parentScroll && parentScroll.scrollHeight > parentScroll.clientHeight) {
        return parentScroll;
      }
    }
    return candidates[0] || null;
  }

  function scrapeVisibleDomMessages(container) {
    const items = container.querySelectorAll('[data-qa="virtual-list-item"], [data-qa="message_container"]');
    const scraped = [];
    let lastKnownAuthor = '';

    for (const item of items) {
      const msgRoot = item.matches('[data-qa="message_container"]')
        ? item
        : item.querySelector('[data-qa="message_container"]') || item;

      // Extraire le timestamp
      let ts = null;
      const itemKey = item.getAttribute('data-item-key') || msgRoot.getAttribute('data-ts');
      if (itemKey && /^\d{10}\.\d+$/.test(itemKey.trim())) {
        ts = itemKey.trim();
      }

      let permalink = '';
      const tsLink = msgRoot.querySelector('a.c-timestamp, a[data-qa="message_timestamp"]');
      if (tsLink) {
        permalink = tsLink.href || '';
        const dataTs = tsLink.getAttribute('data-ts');
        if (!ts && dataTs && /^\d{10}\.\d+$/.test(dataTs)) {
          ts = dataTs;
        }
        if (!ts && permalink) {
          const m = permalink.match(SLACK_ARCHIVE_RE);
          if (m) {
            ts = parsePermalinkTs(m[2]);
          }
        }
      }

      if (!ts) continue;

      // Auteur (les messages groupés consécutifs héritent du dernier auteur affiché)
      const senderEl = msgRoot.querySelector(
        '[data-qa="message_sender_name"], .c-message__sender_button, button[data-message-sender]'
      );
      const senderName = senderEl?.textContent?.trim() || '';
      const senderId = senderEl?.getAttribute('data-message-sender') || '';
      if (senderName) {
        lastKnownAuthor = senderName;
      }

      // Texte du message
      const textEl =
        msgRoot.querySelector('[data-qa="message-text"]') ||
        msgRoot.querySelector('.c-message_kit__blocks') ||
        msgRoot.querySelector('.p-rich_text_block');
      const text = textEl ? textEl.innerText.trim() : '';

      // Réactions
      const reactionEls = msgRoot.querySelectorAll('[data-qa="reactji"], button.c-reaction');
      const reactions = [];
      for (const rEl of reactionEls) {
        const emojiName =
          rEl.querySelector('img')?.getAttribute('data-stringify-emoji')?.replace(/:/g, '') ||
          rEl.querySelector('img')?.getAttribute('alt')?.replace(/:/g, '') ||
          rEl.getAttribute('aria-label')?.split(' ')[0] ||
          'emoji';
        const countText = rEl.querySelector('.c-reaction__count')?.textContent?.trim() || '1';
        reactions.push({
          name: emojiName,
          count: Number(countText) || 1,
          users: []
        });
      }

      // Fichiers visibles
      const fileEls = msgRoot.querySelectorAll(
        '[data-qa="message_file_title"], [data-qa="file_meta_title"], .p-file_image_thumbnail__title'
      );
      const files = [];
      for (const fEl of fileEls) {
        const name = fEl.textContent?.trim();
        const link = fEl.closest('a')?.href || '';
        if (name) {
          files.push({ id: '', name, mimetype: '', size: 0, url: link });
        }
      }

      // Nombre de réponses de thread
      const replyEl = msgRoot.querySelector('[data-qa="message_reply_bar_count"], .c-message__reply_count');
      const replyMatch = replyEl?.textContent?.match(/(\d+)/);
      const replyCount = replyMatch ? Number(replyMatch[1]) : 0;

      const edited = Boolean(msgRoot.querySelector('.c-message__edited_label'));

      scraped.push({
        ts,
        user: senderId,
        user_name: senderName || lastKnownAuthor,
        text,
        is_thread_reply: false,
        thread_ts: replyCount > 0 ? ts : '',
        reply_count: replyCount,
        subtype: '',
        reactions,
        files,
        edited,
        permalink
      });
    }

    return scraped;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function runDomScrollExtraction(options = {}) {
    domCancelRequested = false;
    const container = findMessageScrollContainer();
    if (!container) {
      throw new Error(
        'Zone de messages Slack introuvable dans la page. Assurez-vous qu’un canal est bien ouvert.'
      );
    }

    const maxMessages =
      options.maxMessages && Number(options.maxMessages) > 0 ? Number(options.maxMessages) : null;
    const minTs = options.dateFrom ? Date.parse(`${options.dateFrom}T00:00:00.000Z`) / 1000 : null;

    const collectedMap = new Map();
    const collectCurrent = () => {
      const visible = scrapeVisibleDomMessages(container);
      let added = 0;
      for (const msg of visible) {
        const prev = collectedMap.get(msg.ts);
        if (!prev) {
          collectedMap.set(msg.ts, msg);
          added += 1;
        } else if (msg.text.length > prev.text.length || (!prev.user_name && msg.user_name)) {
          collectedMap.set(msg.ts, {
            ...prev,
            ...msg,
            user_name: msg.user_name || prev.user_name
          });
        }
      }
      return added;
    };

    // Commencer en bas du canal pour collecter les messages récents
    container.scrollTop = container.scrollHeight;
    await sleep(450);
    collectCurrent();

    let stagnantRounds = 0;
    let step = 0;
    const maxSteps = 2000;

    while (step < maxSteps) {
      if (domCancelRequested) {
        const err = new Error('Extraction annulée par l’utilisateur.');
        err.code = 'aborted';
        throw err;
      }

      step += 1;
      const beforeScrollTop = container.scrollTop;
      const beforeCount = collectedMap.size;

      // Remonter d'environ 80 % de la hauteur visible
      const scrollStep = Math.max(container.clientHeight * 0.8, 350);
      container.scrollTop = Math.max(0, beforeScrollTop - scrollStep);

      await sleep(550);
      collectCurrent();

      chrome.runtime
        .sendMessage({
          type: 'DOM_EXTRACTION_PROGRESS',
          progress: {
            phase: 'dom_scroll',
            detail: `Défilement DOM en cours (étape ${step})…`,
            messagesFetched: collectedMap.size,
            threadsFetched: 0,
            threadsTotal: 0,
            usersResolved: 0,
            usersTotal: 0
          }
        })
        .catch(() => {});

      if (maxMessages && collectedMap.size >= maxMessages) {
        break;
      }

      if (minTs !== null) {
        const oldestCollected = Math.min(...Array.from(collectedMap.keys()).map(Number));
        if (Number.isFinite(oldestCollected) && oldestCollected < minTs) {
          break;
        }
      }

      const grew = collectedMap.size > beforeCount;
      const moved = Math.abs(container.scrollTop - beforeScrollTop) > 2;

      if (!grew && !moved && container.scrollTop <= 5) {
        stagnantRounds += 1;
        // Laisser le temps à Slack de charger les anciens messages si le réseau est lent
        await sleep(700);
        collectCurrent();
        if (stagnantRounds >= 5) {
          break;
        }
      } else {
        stagnantRounds = 0;
      }
    }

    return Array.from(collectedMap.values());
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return false;

    if (message.type === 'GET_SLACK_CONTEXT') {
      try {
        sendResponse({ ok: true, context: getSlackContext() });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Erreur lecture contexte Slack' });
      }
      return false;
    }

    if (message.type === 'PROXY_SLACK_API_FETCH') {
      proxySlackApiFetch(message.payload)
        .then((res) => sendResponse({ ok: true, ...res }))
        .catch((err) => sendResponse({ ok: false, error: err?.message || 'Erreur proxy fetch' }));
      return true;
    }

    if (message.type === 'START_DOM_EXTRACTION') {
      runDomScrollExtraction(message.options)
        .then((messages) => sendResponse({ ok: true, messages }))
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err?.message || 'Erreur extraction DOM',
            code: err?.code || 'dom_error'
          })
        );
      return true;
    }

    if (message.type === 'CANCEL_DOM_EXTRACTION') {
      domCancelRequested = true;
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });
})();
