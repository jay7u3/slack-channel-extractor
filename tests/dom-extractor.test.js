import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeDomMessages, finalizeDomMessages } from '../src/lib/dom-extractor.js';

test('mergeDomMessages deduplicates by ts and preserves richer fields', () => {
  const first = [
    { ts: '1700000100.000000', user_name: 'Alice', text: 'Court', reactions: [] }
  ];
  const second = [
    { ts: '1700000100.000000', user_name: '', text: 'Texte beaucoup plus complet', reactions: [{ name: 'heart', count: 1 }] },
    { ts: '1700000200.000000', user_name: 'Bob', text: 'Deuxième message' }
  ];

  const merged = mergeDomMessages(first, second);
  assert.equal(merged.length, 2);
  const firstItem = merged.find((m) => m.ts === '1700000100.000000');
  assert.equal(firstItem.user_name, 'Alice');
  assert.equal(firstItem.text, 'Texte beaucoup plus complet');
  assert.equal(firstItem.reactions.length, 1);
});

test('finalizeDomMessages filters by date range, applies maxMessages and sorts', () => {
  const items = [
    { ts: '1768348800.000000', text: '2026-01-14' },
    { ts: '1768435200.000000', text: '2026-01-15' },
    { ts: '1768521600.000000', text: '2026-01-16' },
    { ts: '1768608000.000000', text: '2026-01-17' }
  ];

  const filtered = finalizeDomMessages(items, {
    dateFrom: '2026-01-15',
    dateTo: '2026-01-16',
    sortOldestFirst: true
  });
  assert.deepEqual(
    filtered.map((m) => m.text),
    ['2026-01-15', '2026-01-16']
  );

  const limited = finalizeDomMessages(items, {
    maxMessages: 2,
    sortOldestFirst: true
  });
  assert.deepEqual(
    limited.map((m) => m.text),
    ['2026-01-16', '2026-01-17']
  );
});
