import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractChannelMessages,
  SlackApiError,
  dateInputToSlackTs
} from '../src/lib/slack-api.js';

function createJsonResponse(body, status = 200, headers = {}) {
  return {
    status,
    headers: {
      get: (k) => headers[k.toLowerCase()] ?? headers[k] ?? null
    },
    json: async () => body
  };
}

test('dateInputToSlackTs converts YYYY-MM-DD to UTC boundaries', () => {
  assert.equal(dateInputToSlackTs('2026-01-15', 'start'), '1768435200.000000');
  assert.equal(dateInputToSlackTs('2026-01-15', 'end'), '1768521599.999000');
  assert.equal(dateInputToSlackTs('invalid', 'start'), undefined);
});

test('extractChannelMessages paginates history, fetches threads, resolves users and sorts chronologically', async () => {
  const calls = [];
  const mockFetch = async (url, opts) => {
    const method = url.split('/api/')[1];
    const params = new URLSearchParams(opts.body);
    calls.push({ method, params: Object.fromEntries(params.entries()) });

    if (method === 'conversations.info') {
      return createJsonResponse({
        ok: true,
        channel: { id: 'C1', name: 'produit', is_private: false, topic: { value: 'Roadmap' } }
      });
    }

    if (method === 'conversations.history') {
      const cursor = params.get('cursor');
      if (!cursor) {
        return createJsonResponse({
          ok: true,
          messages: [
            { ts: '1700000300.000000', user: 'U2', text: 'Message 3 pour <@U3>' },
            { ts: '1700000200.000000', user: 'U1', text: 'Message 2 avec thread', reply_count: 1, thread_ts: '1700000200.000000' }
          ],
          response_metadata: { next_cursor: 'page2' }
        });
      }
      return createJsonResponse({
        ok: true,
        messages: [
          { ts: '1700000100.000000', user: 'U1', text: 'Message 1' }
        ],
        response_metadata: { next_cursor: '' }
      });
    }

    if (method === 'conversations.replies') {
      return createJsonResponse({
        ok: true,
        messages: [
          { ts: '1700000200.000000', user: 'U1', text: 'Message 2 avec thread', thread_ts: '1700000200.000000' },
          { ts: '1700000250.000000', user: 'U2', text: 'Réponse dans le fil', thread_ts: '1700000200.000000' }
        ],
        response_metadata: { next_cursor: '' }
      });
    }

    if (method === 'users.info') {
      const uid = params.get('user');
      const names = { U1: 'Alice', U2: 'Bob', U3: 'Charlie' };
      return createJsonResponse({
        ok: true,
        user: {
          id: uid,
          name: names[uid].toLowerCase(),
          profile: { display_name: names[uid], email: `${names[uid].toLowerCase()}@example.com` }
        }
      });
    }

    return createJsonResponse({ ok: false, error: 'unknown_method' });
  };

  const progressEvents = [];
  const result = await extractChannelMessages({
    token: 'xoxp-test-token',
    teamUrl: 'https://equipe.slack.com/',
    channelId: 'C1',
    options: {
      includeThreads: true,
      resolveUsers: true,
      sortOldestFirst: true,
      pageDelayMs: 0
    },
    onProgress: (p) => progressEvents.push(p),
    fetchImpl: mockFetch
  });

  assert.equal(result.channel.name, 'produit');
  assert.equal(result.messages.length, 4);
  assert.deepEqual(
    result.messages.map((m) => m.ts),
    ['1700000100.000000', '1700000200.000000', '1700000250.000000', '1700000300.000000']
  );
  assert.equal(result.messages[2].is_thread_reply, true);
  assert.equal(result.stats.threadReplies, 1);
  assert.equal(result.usersMap.get('U1').name, 'Alice');
  assert.equal(result.usersMap.get('U3').name, 'Charlie');
  assert.ok(progressEvents.length >= 4);
});

test('extractChannelMessages retries on HTTP 429 rate limit', async () => {
  let historyAttempts = 0;
  const mockFetch = async (url) => {
    const method = url.split('/api/')[1];
    if (method === 'conversations.info') {
      return createJsonResponse({ ok: true, channel: { id: 'C1', name: 'general' } });
    }
    if (method === 'conversations.history') {
      historyAttempts += 1;
      if (historyAttempts === 1) {
        return createJsonResponse({ ok: false, error: 'ratelimited' }, 429, { 'Retry-After': '0' });
      }
      return createJsonResponse({
        ok: true,
        messages: [{ ts: '1700000001.000000', user: 'U1', text: 'Après retry' }]
      });
    }
    return createJsonResponse({ ok: true });
  };

  // Remplacer setTimeout par résolution immédiate n'est pas nécessaire si Retry-After=0 -> 1s ;
  // mais pour que le test reste rapide (< 1.5s), vérifions que 1 seul retry passe rapidement.
  const result = await extractChannelMessages({
    token: 'xoxb-test',
    channelId: 'C1',
    options: { includeThreads: false, resolveUsers: false, pageDelayMs: 0 },
    fetchImpl: mockFetch
  });

  assert.equal(historyAttempts, 2);
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].text, 'Après retry');
});

test('extractChannelMessages respects AbortSignal cancellation', async () => {
  const controller = new AbortController();
  controller.abort();

  await assert.rejects(
    () =>
      extractChannelMessages({
        token: 'xoxb-test',
        channelId: 'C1',
        signal: controller.signal,
        fetchImpl: async () => createJsonResponse({ ok: true, messages: [] })
      }),
    (err) => err instanceof SlackApiError && err.code === 'aborted'
  );
});
