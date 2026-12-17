const { test } = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../app');

async function withServer(pool, fn) {
  const server = createApp(pool).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

test('GET /health geeft 200 als de databank bereikbaar is', async () => {
  const pool = { query: async () => ({ rows: [{ '?column?': 1 }] }) };
  await withServer(pool, async (base) => {
    const res = await fetch(`${base}/health`);
    assert.strictEqual(res.status, 200);
  });
});

test('GET /health geeft 503 als de databank niet bereikbaar is', async () => {
  const pool = { query: async () => { throw new Error('down'); } };
  await withServer(pool, async (base) => {
    const res = await fetch(`${base}/health`);
    assert.strictEqual(res.status, 503);
  });
});

test('GET /notes geeft de lijst met notities terug', async () => {
  const pool = { query: async () => ({ rows: [{ id: 1, content: 'hallo' }] }) };
  await withServer(pool, async (base) => {
    const res = await fetch(`${base}/notes`);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body[0].content, 'hallo');
  });
});

test('POST /notes slaat een notitie op en geeft 201', async () => {
  const pool = { query: async (sql, params) => ({ rows: [{ id: 2, content: params[0] }] }) };
  await withServer(pool, async (base) => {
    const res = await fetch(`${base}/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'test' }),
    });
    assert.strictEqual(res.status, 201);
    assert.strictEqual((await res.json()).content, 'test');
  });
});

test('POST /notes zonder content geeft 400', async () => {
  const pool = { query: async () => ({ rows: [] }) };
  await withServer(pool, async (base) => {
    const res = await fetch(`${base}/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.strictEqual(res.status, 400);
  });
});
