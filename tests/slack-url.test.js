import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSlackUrl,
  parseSlackPermalinkTs,
  extractSessionFromLocalConfig,
  normalizeTeamUrl,
  buildPermalink
} from '../src/lib/slack-url.js';

test('parseSlackUrl parses standard app.slack.com channel URL', () => {
  const res = parseSlackUrl('https://app.slack.com/client/T0123ABC/C0456DEF');
  assert.equal(res.isSlack, true);
  assert.equal(res.teamId, 'T0123ABC');
  assert.equal(res.channelId, 'C0456DEF');
  assert.equal(res.threadTs, null);
});

test('parseSlackUrl parses Enterprise Grid thread URL', () => {
  const res = parseSlackUrl(
    'https://app.slack.com/client/E9988GRID/G7766PRIV/thread/G7766PRIV-1700000000.123456'
  );
  assert.equal(res.isSlack, true);
  assert.equal(res.teamId, 'E9988GRID');
  assert.equal(res.channelId, 'G7766PRIV');
  assert.equal(res.threadTs, '1700000000.123456');
});

test('parseSlackUrl parses archive permalink URL', () => {
  const res = parseSlackUrl('https://mon-equipe.slack.com/archives/C12345678/p1700000000123456');
  assert.equal(res.isSlack, true);
  assert.equal(res.channelId, 'C12345678');
  assert.equal(res.workspaceDomain, 'mon-equipe');
  assert.equal(res.threadTs, '1700000000.123456');
});

test('parseSlackUrl rejects non-Slack URLs', () => {
  const res = parseSlackUrl('https://example.com/client/T123/C456');
  assert.equal(res.isSlack, false);
  assert.equal(res.channelId, null);
});

test('parseSlackPermalinkTs formats 16-digit and dotted timestamps', () => {
  assert.equal(parseSlackPermalinkTs('p1700000000123456'), '1700000000.123456');
  assert.equal(parseSlackPermalinkTs('1700000000.654321'), '1700000000.654321');
  assert.equal(parseSlackPermalinkTs('invalid'), null);
});

test('extractSessionFromLocalConfig matches target teamId and falls back to lastActiveTeamId', () => {
  const raw = JSON.stringify({
    lastActiveTeamId: 'T222',
    teams: {
      T111: {
        id: 'T111',
        name: 'Equipe Alpha',
        domain: 'alpha',
        url: 'https://alpha.slack.com/',
        token: 'xoxc-alpha-token'
      },
      T222: {
        id: 'T222',
        name: 'Equipe Beta',
        domain: 'beta',
        url: 'https://beta.slack.com/',
        token: 'xoxc-beta-token'
      }
    }
  });

  const matched = extractSessionFromLocalConfig([raw], 'T111');
  assert.equal(matched.token, 'xoxc-alpha-token');
  assert.equal(matched.teamName, 'Equipe Alpha');
  assert.equal(matched.teamUrl, 'https://alpha.slack.com/');

  const fallback = extractSessionFromLocalConfig([raw], null);
  assert.equal(fallback.token, 'xoxc-beta-token');
  assert.equal(fallback.teamId, 'T222');
});

test('normalizeTeamUrl and buildPermalink produce valid URLs', () => {
  assert.equal(normalizeTeamUrl('https://demo.slack.com/messages', null), 'https://demo.slack.com/');
  assert.equal(normalizeTeamUrl(null, 'DemoCorp'), 'https://democorp.slack.com/');
  assert.equal(normalizeTeamUrl('https://evil.com/', null), 'https://slack.com/');
  assert.equal(
    buildPermalink('https://demo.slack.com/', 'C999', '1700000000.000100'),
    'https://demo.slack.com/archives/C999/p1700000000000100'
  );
});
