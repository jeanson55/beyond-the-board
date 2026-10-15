import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchLichessJson } from '../src/lichessApi.js';

test('Lichess API requests are serialized and parse JSON responses', async () => {
  const originalFetch = globalThis.fetch;
  let active = 0;
  let maximumActive = 0;
  globalThis.fetch = async (url) => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise(resolve=>setTimeout(resolve, 10));
    active -= 1;
    return { ok:true, json:async()=>({ url }) };
  };
  try {
    const results = await Promise.all([fetchLichessJson('/api/puzzle/daily'), fetchLichessJson('/masters?fen=start')]);
    assert.equal(maximumActive, 1);
    assert.match(results[0].url, /api\/puzzle\/daily$/);
    assert.match(results[1].url, /\/masters\?/);
  } finally { globalThis.fetch = originalFetch; }
});

test('Lichess API rate limits produce a clear retry message', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok:false, status:429 });
  try { await assert.rejects(fetchLichessJson('/api/puzzle/daily'), /wait a minute/i); }
  finally { globalThis.fetch = originalFetch; }
});
