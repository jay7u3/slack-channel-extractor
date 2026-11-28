/**
 * Utilitaires de parsing des URLs Slack et de la configuration locale.
 */

const SLACK_CLIENT_RE = /^\/client\/([TE][A-Z0-9]+)\/([CDG][A-Z0-9]+)(?:\/thread\/[CDG][A-Z0-9]+-([0-9]+\.[0-9]+))?/i;
const SLACK_ARCHIVE_RE = /^\/archives\/([CDG][A-Z0-9]+)(?:\/p([0-9]{10,}))?/i;
const SLACK_MESSAGES_RE = /^\/messages\/([CDG][A-Z0-9]+)/i;

/**
 * Convertit un identifiant de permalink Slack (`p1700000000123456` ou `1700000000123456`)
 * en timestamp Slack (`1700000000.123456`).
 * @param {string} raw
 * @returns {string|null}
 */
export function parseSlackPermalinkTs(raw) {
  if (!raw) return null;
  const cleaned = String(raw).replace(/^p/i, '').trim();
  if (/^\d+\.\d+$/.test(cleaned)) {
    return cleaned;
  }
  if (/^\d{16}$/.test(cleaned)) {
    return `${cleaned.slice(0, 10)}.${cleaned.slice(10)}`;
  }
  if (/^\d{10}$/.test(cleaned)) {
    return `${cleaned}.000000`;
  }
  return null;
}

/**
 * Analyse une URL Slack pour en extraire teamId, channelId, threadTs et domaine.
 * @param {string} urlString
 * @returns {{
 *   isSlack: boolean,
 *   teamId: string|null,
 *   channelId: string|null,
 *   threadTs: string|null,
 *   workspaceDomain: string|null
 * }}
 */
export function parseSlackUrl(urlString) {
  const empty = {
    isSlack: false,
    teamId: null,
    channelId: null,
    threadTs: null,
    workspaceDomain: null
  };

  if (!urlString || typeof urlString !== 'string') {
    return empty;
  }

  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    return empty;
  }

  const host = parsed.hostname.toLowerCase();
  const isSlackHost = host === 'slack.com' || host.endsWith('.slack.com');
  if (!isSlackHost) {
    return empty;
  }

  const workspaceDomain =
    host !== 'app.slack.com' && host !== 'slack.com' && host.endsWith('.slack.com')
      ? host.slice(0, -'.slack.com'.length)
      : null;

  const clientMatch = parsed.pathname.match(SLACK_CLIENT_RE);
  if (clientMatch) {
    return {
      isSlack: true,
      teamId: clientMatch[1].toUpperCase(),
      channelId: clientMatch[2].toUpperCase(),
      threadTs: clientMatch[3] || null,
      workspaceDomain
    };
  }

  const archiveMatch = parsed.pathname.match(SLACK_ARCHIVE_RE);
  if (archiveMatch) {
    return {
      isSlack: true,
      teamId: null,
      channelId: archiveMatch[1].toUpperCase(),
      threadTs: archiveMatch[2] ? parseSlackPermalinkTs(archiveMatch[2]) : null,
      workspaceDomain
    };
  }

  const messagesMatch = parsed.pathname.match(SLACK_MESSAGES_RE);
  if (messagesMatch) {
    return {
      isSlack: true,
      teamId: null,
      channelId: messagesMatch[1].toUpperCase(),
      threadTs: null,
      workspaceDomain
    };
  }

  return {
    isSlack: true,
    teamId: null,
    channelId: null,
    threadTs: null,
    workspaceDomain
  };
}

/**
 * Extrait le token de session (`xoxc-...`) et les métadonnées d'équipe
 * depuis les objets `localConfig_v2` / `localConfig_v3` du localStorage Slack.
 * @param {Array<string|object>} rawConfigs
 * @param {string|null} targetTeamId
 * @returns {{
 *   token: string|null,
 *   teamId: string|null,
 *   teamName: string|null,
 *   teamUrl: string|null,
 *   domain: string|null
 * }}
 */
export function extractSessionFromLocalConfig(rawConfigs, targetTeamId = null) {
  const empty = {
    token: null,
    teamId: null,
    teamName: null,
    teamUrl: null,
    domain: null
  };

  if (!Array.isArray(rawConfigs)) {
    return empty;
  }

  const normalizedTarget = targetTeamId ? String(targetTeamId).toUpperCase() : null;

  for (const raw of rawConfigs) {
    if (!raw) continue;
    let config = raw;
    if (typeof raw === 'string') {
      try {
        config = JSON.parse(raw);
      } catch {
        continue;
      }
    }

    if (!config || typeof config !== 'object') continue;
    const teams = config.teams;
    if (!teams || typeof teams !== 'object') continue;

    const entries = Object.values(teams).filter(
      (team) => team && typeof team === 'object' && typeof team.token === 'string' && team.token.length > 0
    );

    if (entries.length === 0) continue;

    let selected = null;
    if (normalizedTarget) {
      selected =
        entries.find((t) => String(t.id || '').toUpperCase() === normalizedTarget) ||
        entries.find((t) => String(t.enterprise_id || '').toUpperCase() === normalizedTarget);
    }

    if (!selected && config.lastActiveTeamId) {
      const lastId = String(config.lastActiveTeamId).toUpperCase();
      selected = entries.find((t) => String(t.id || '').toUpperCase() === lastId) || null;
    }

    if (!selected) {
      selected = entries[0];
    }

    if (selected) {
      const teamUrl = normalizeTeamUrl(selected.url, selected.domain);
      return {
        token: selected.token,
        teamId: selected.id || normalizedTarget || null,
        teamName: selected.name || selected.domain || null,
        teamUrl,
        domain: selected.domain || extractDomainFromUrl(teamUrl)
      };
    }
  }

  return empty;
}

/**
 * Normalise l'URL de base d'un workspace Slack (ex: `https://monworkspace.slack.com/`).
 * @param {string|null|undefined} url
 * @param {string|null|undefined} domain
 * @returns {string}
 */
export function normalizeTeamUrl(url, domain) {
  if (url && typeof url === 'string') {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' && parsed.hostname.endsWith('.slack.com')) {
        return `${parsed.origin}/`;
      }
    } catch {
      // Fallback below
    }
  }

  if (domain && typeof domain === 'string' && /^[a-z0-9-]+$/i.test(domain.trim())) {
    return `https://${domain.trim().toLowerCase()}.slack.com/`;
  }

  return 'https://slack.com/';
}

function extractDomainFromUrl(teamUrl) {
  try {
    const host = new URL(teamUrl).hostname.toLowerCase();
    if (host.endsWith('.slack.com') && host !== 'app.slack.com') {
      return host.slice(0, -'.slack.com'.length);
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * Construit un permalien Slack pour un message.
 * @param {string|null} teamUrl
 * @param {string|null} channelId
 * @param {string|null} ts
 * @returns {string}
 */
export function buildPermalink(teamUrl, channelId, ts) {
  if (!channelId || !ts) return '';
  const base = normalizeTeamUrl(teamUrl, null);
  const compactTs = String(ts).replace('.', '');
  if (!/^\d+$/.test(compactTs)) return '';
  return `${base}archives/${encodeURIComponent(channelId)}/p${compactTs}`;
}
