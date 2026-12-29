// Tests push.js against a fake Zoho API (no network).
import assert from 'assert';
import { pushAll, decide, daysBetween } from './push.js';

process.env.ZOHO_CLIENT_ID = 'id';
process.env.ZOHO_CLIENT_SECRET = 'secret';
process.env.ZOHO_REFRESH_TOKEN = 'refresh';

function fakeZoho(existing) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push(`${opts.method} ${url.split('?')[0].replace(/https:\/\/[^/]+/, '')}`);
    const ok = b => ({ status: 200, json: async () => b });
    if (url.includes('/oauth/v2/token')) return ok({ access_token: 't' });
    if (url.includes('organization_id=bad')) return { status: 401, json: async () => ({ code: 57, message: 'not authorized' }) };
    if (url.includes('/exchangerates') && opts.method === 'GET') return ok({ code: 0, exchange_rates: existing });
    if (url.includes('/settings/currencies') && opts.method === 'GET') return ok({ code: 0, currencies: [{ currency_code: 'EUR', currency_id: 'c1' }] });
    return ok({ code: 0, message: 'done' });
  };
  return { fetchImpl, calls };
}

const rateData = { ok: true, rateDate: '2026-11-20', rates: { EUR: 4.037045 } };
const config = { staleAfterDays: 4, orgs: [{ name: 'A', organizationId: '1', dc: 'com', credentials: 'ZOHO', currencies: ['EUR'] }] };

// decide()
assert.deepStrictEqual(decide([], '2026-11-20', 4), { action: 'create' });
assert.strictEqual(decide([{ effective_date: '2026-11-20', rate: 4, exchange_rate_id: 'x' }], '2026-11-20', 4).action, 'skip');
assert.strictEqual(decide([{ effective_date: '2026-11-20', rate: 4.1, exchange_rate_id: 'x' }], '2026-11-20', 4).action, 'update');
assert.strictEqual(daysBetween('2026-11-20', '2026-11-23'), 3);

// New rate -> POST
let z = fakeZoho([]);
let r = await pushAll({ rateData, config, fetchImpl: z.fetchImpl, today: '2026-11-21' });
assert.deepStrictEqual(r.problems, []);
assert.ok(z.calls.some(c => c.startsWith('POST /books/v3/settings/currencies/c1/exchangerates')));

// Weekend, same rate already saved -> no write
z = fakeZoho([{ effective_date: '2026-11-20', rate: 4.037045, exchange_rate_id: 'e1' }]);
r = await pushAll({ rateData, config, fetchImpl: z.fetchImpl, today: '2026-11-22' });
assert.deepStrictEqual(r.problems, []);
assert.ok(!z.calls.some(c => c.startsWith('POST /books') || c.startsWith('PUT')));
assert.match(r.lines[0], /already saved - no new CBUAE rate since then/);

// Same day, already saved by an earlier run -> "saved earlier today"
z = fakeZoho([{ effective_date: '2026-11-20', rate: 4.037045, exchange_rate_id: 'e1' }]);
r = await pushAll({ rateData, config, fetchImpl: z.fetchImpl, today: '2026-11-20' });
assert.match(r.lines[0], /saved earlier today, no change/);

// Different saved rate -> PUT
z = fakeZoho([{ effective_date: '2026-11-20', rate: 4.1, exchange_rate_id: 'e1' }]);
r = await pushAll({ rateData, config, fetchImpl: z.fetchImpl, today: '2026-11-21' });
assert.ok(z.calls.some(c => c.startsWith('PUT /books/v3/settings/currencies/c1/exchangerates/e1')));

// Stale rate -> problem reported
z = fakeZoho([{ effective_date: '2026-11-20', rate: 4.037045, exchange_rate_id: 'e1' }]);
r = await pushAll({ rateData, config, fetchImpl: z.fetchImpl, today: '2026-11-26' });
assert.match(r.problems[0], /6 days old/);

// One org failing does not stop the next
z = fakeZoho([]);
const two = { staleAfterDays: 4, orgs: [
  { name: 'Bad', organizationId: 'bad', dc: 'com', credentials: 'ZOHO', currencies: ['EUR'] },
  { name: 'Good', organizationId: '2', dc: 'com', credentials: 'ZOHO', currencies: ['EUR'] }
] };
r = await pushAll({ rateData, config: two, fetchImpl: z.fetchImpl, today: '2026-11-21' });
assert.strictEqual(r.problems.length, 1);
assert.match(r.problems[0], /Bad/);
assert.match(r.lines[0], /Good.*saved EUR/);

// Missing secrets -> clear message
delete process.env.ZOHO_REFRESH_TOKEN;
r = await pushAll({ rateData, config, fetchImpl: fakeZoho([]).fetchImpl, today: '2026-11-21' });
assert.match(r.problems[0], /ZOHO_REFRESH_TOKEN/);

// Bad rate file -> nothing pushed
r = await pushAll({ rateData: { ok: false }, config, fetchImpl: fakeZoho([]).fetchImpl });
assert.match(r.problems[0], /missing or invalid/);

console.log('push tests passed');
