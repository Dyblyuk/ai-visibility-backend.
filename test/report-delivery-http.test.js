import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PGlite } from '@electric-sql/pglite';

// Exercise the actual HTTP handlers and SQL without a production database,
// providers, CRM events, or messages to Telegram subscribers.
const databases = [];
pg.Pool = class {
  constructor() { this.db = new PGlite(); databases.push(this.db); }
  query(sql, values) { return this.db.query(sql, values); }
  end() { return this.db.close(); }
};
process.env.REPORT_DATABASE_URL = 'postgresql://synthetic-delivery-fixture';
process.env.SENDPULSE_TRACKING_SECRET = 'synthetic-sendpulse-test-secret-00000000';
process.env.LEAD_WEBHOOK_URL = '';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.RENDER_EXTERNAL_URL = 'https://reports.example.test';
const originalFetch = globalThis.fetch;
globalThis.fetch = (url, options) => {
  if (!String(url).startsWith('http://127.0.0.1:')) throw new Error('Unexpected external request');
  return originalFetch(url, options);
};
const { app } = await import('../server.js');
app.locals.validateBusinessWebsite = async () => ({ website: 'https://fixture.example', brand: 'Synthetic report' });

test('SendPulse HTTP delivery sends once, requires a receipt to reopen, and isolates Telegram chats', async () => {
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (route, body, authorized = true) => {
    const response = await fetch(base + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json',
        ...(authorized ? { 'x-sendpulse-tracking-secret': process.env.SENDPULSE_TRACKING_SECRET } : {}) },
      body: JSON.stringify(body)
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    const saved = await post('/api/save-report', { brand: 'Synthetic report', website: 'fixture.example', niche: 'Fixture', engines: [] });
    assert.equal(saved.status, 200);
    const delivery = { token: saved.body.token, chatId: '990001', deliveryMode: 'once' };
    const receipt = { token: delivery.token, chatId: delivery.chatId, operation: 'complete' };
    assert.equal((await post('/api/sendpulse-report', delivery, false)).status, 401);
    assert.equal((await post('/api/sendpulse-report', { ...delivery, chatId: '{{telegram_id}}' })).status, 422);
    const attempts = await Promise.all([1, 2].map(() => post('/api/sendpulse-report', delivery)));
    assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
    const issued = attempts.find(r => r.status === 200).body;
    assert.equal((await post('/api/sendpulse-report/receipt', { ...receipt, operation: 'reopen' })).status, 404);
    assert.equal((await post('/api/sendpulse-report/receipt', { ...receipt, chatId: '990002' })).status, 404);
    assert.equal((await post('/api/sendpulse-report/receipt', receipt, false)).status, 401);
    assert.equal((await post('/api/sendpulse-report/receipt', { ...receipt, operation: 'invalid' })).status, 422);
    assert.equal((await post('/api/sendpulse-report/receipt', receipt)).status, 200);
    assert.equal((await post('/api/sendpulse-report/receipt', receipt)).status, 200);
    assert.equal((await post('/api/sendpulse-report', delivery)).status, 409);
    assert.equal((await post('/api/sendpulse-report', { ...delivery, chatId: '990002' })).status, 409);
    const reopened = await post('/api/sendpulse-report/receipt', { ...receipt, operation: 'reopen' });
    assert.equal(reopened.status, 200);
    assert.equal(reopened.body.pdfUrl, issued.pdfUrl);
    assert.equal(reopened.body.reportUrl, issued.reportUrl);
    assert.equal((await post('/api/sendpulse-report/receipt', { ...receipt, chatId: '990002', operation: 'reopen' })).status, 404);
    const pdf = await fetch(base + new URL(issued.pdfUrl).pathname);
    assert.equal(pdf.status, 200);
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
    const next = await post('/api/save-report', { brand: 'Second synthetic report', website: 'fixture.example', engines: [] });
    assert.equal((await post('/api/sendpulse-report', { ...delivery, token: next.body.token })).status, 200);
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise(resolve => server.close(resolve));
    for (const db of databases) await db.close();
  }
});
