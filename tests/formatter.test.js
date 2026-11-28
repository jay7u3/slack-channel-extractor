import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveSlackText,
  normalizeMessages,
  escapeCsvCell,
  formatAsCsv,
  formatAsJson,
  buildExportFilename,
  utf8ToBase64DataUrl
} from '../src/lib/formatter.js';

test('resolveSlackText resolves user mentions, channels, links, and HTML entities', () => {
  const usersMap = new Map([['U12345', { name: 'Alice Dupont' }]]);
  const raw = 'Bonjour <@U12345>, voir <#C999|general> &amp; <https://example.com|la doc> <!here> &lt;ok&gt;';
  const resolved = resolveSlackText(raw, usersMap);
  assert.equal(resolved, 'Bonjour @Alice Dupont, voir #general & la doc (https://example.com) @here <ok>');
});

test('normalizeMessages enriches messages with users, reactions, files and permalinks', () => {
  const usersMap = new Map([
    ['U1', { name: 'Claire', email: 'claire@example.com' }]
  ]);
  const rawMessages = [
    {
      ts: '1700000000.000200',
      user: 'U1',
      text: 'Rapport envoyé &amp; validé !',
      reply_count: 2,
      reactions: [{ name: 'thumbsup', count: 3, users: ['U1', 'U2', 'U3'] }],
      files: [{ id: 'F1', name: 'bilan.pdf', mimetype: 'application/pdf', size: 1024, url_private: 'https://files.slack.com/bilan.pdf' }],
      edited: { user: 'U1', ts: '1700000010.000000' }
    }
  ];

  const normalized = normalizeMessages(rawMessages, {
    usersMap,
    channelId: 'C100',
    teamUrl: 'https://equipe.slack.com/'
  });

  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].user_name, 'Claire');
  assert.equal(normalized[0].user_email, 'claire@example.com');
  assert.equal(normalized[0].text, 'Rapport envoyé & validé !');
  assert.equal(normalized[0].edited, true);
  assert.equal(normalized[0].permalink, 'https://equipe.slack.com/archives/C100/p1700000000000200');
});

test('escapeCsvCell handles quotes, delimiters and newlines according to RFC 4180', () => {
  assert.equal(escapeCsvCell('simple', ','), 'simple');
  assert.equal(escapeCsvCell('a,b', ','), '"a,b"');
  assert.equal(escapeCsvCell('dit "bonjour"', ','), '"dit ""bonjour"""');
  assert.equal(escapeCsvCell('ligne 1\nligne 2', ';'), '"ligne 1\nligne 2"');
  assert.equal(escapeCsvCell('a;b', ';'), '"a;b"');
});

test('formatAsCsv outputs UTF-8 BOM, headers, and escaped rows with custom delimiter', () => {
  const normalized = normalizeMessages(
    [
      {
        ts: '1700000000.000100',
        user: 'U1',
        user_name: 'Jean',
        text: 'Bonjour; voici "le" résumé\nLigne 2',
        reactions: [{ name: 'tada', count: 2 }]
      }
    ],
    { channelId: 'C1', teamUrl: 'https://demo.slack.com/' }
  );

  const csv = formatAsCsv(normalized, { delimiter: ';', includeBom: true });
  assert.equal(csv.startsWith('\uFEFF'), true);
  assert.match(csv, /^﻿ts;date_iso;date_local;user_id;user_name;/);
  assert.ok(csv.includes('"Bonjour; voici ""le"" résumé\nLigne 2"'));
  assert.ok(csv.includes('tada (2)'));
});

test('formatAsJson outputs valid structured JSON with metadata', () => {
  const normalized = normalizeMessages([{ ts: '1700000000.000100', user: 'U1', text: 'Hello' }]);
  const jsonStr = formatAsJson(normalized, {
    exportedAt: '2026-11-28T16:00:00.000Z',
    channel: { id: 'C1', name: 'general' },
    options: { includeThreads: true }
  });
  const parsed = JSON.parse(jsonStr);
  assert.equal(parsed.channel.name, 'general');
  assert.equal(parsed.message_count, 1);
  assert.equal(parsed.messages[0].text, 'Hello');
});

test('buildExportFilename sanitizes channel names and adds timestamp', () => {
  const dt = new Date(2026, 10, 28, 17, 5);
  const name = buildExportFilename('Équipe Produit / Q4!', 'C123', 'csv', dt);
  assert.equal(name, 'slack-equipe-produit-q4-2026-11-28_17-05.csv');
});

test('utf8ToBase64DataUrl round-trips accented French characters and emojis', () => {
  const text = 'Café, résumé, ça fonctionne 🚀 !';
  const dataUrl = utf8ToBase64DataUrl(text, 'text/csv;charset=utf-8');
  assert.ok(dataUrl.startsWith('data:text/csv;charset=utf-8;base64,'));
  const base64 = dataUrl.split(',')[1];
  const decoded = Buffer.from(base64, 'base64').toString('utf8');
  assert.equal(decoded, text);
});
