/**
 * Pushes the CBUAE rate(s) in public/rate.json into every Zoho Books
 * organization listed in orgs.json, using the Zoho Books API.
 *
 * - Saves each rate with the date CBUAE published it as the effective date.
 * - If that date is already saved with the same rate (weekend, public holiday,
 *   no new publication), nothing is written: Books keeps using the latest rate
 *   on or before an invoice's date.
 * - If the saved rate differs, it is corrected.
 * - Flags a stale rate (no new CBUAE publication for more than staleAfterDays).
 * - One org failing does not stop the others. Any problem makes the job exit 1,
 *   which marks the GitHub run failed and triggers the alert step.
 *
 * Secrets (per credentials prefix, e.g. ZOHO): ZOHO_CLIENT_ID,
 * ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN.
 */
import fs from 'fs';

const RATE_FILE = 'public/rate.json';
const CONFIG_FILE = 'orgs.json';
const SUMMARY_FILE = process.env.PUSH_SUMMARY_FILE || 'push-summary.md';

export function daysBetween(fromIso, toIso) {
  return Math.round((Date.parse(toIso + 'T00:00:00Z') - Date.parse(fromIso + 'T00:00:00Z')) / 86400000);
}

export function dubaiToday(now = new Date()) {
  return new Date(now.getTime() + 4 * 3600000).toISOString().slice(0, 10);
}

// Decide what to do for one currency, given what Books already holds.
export function decide(existingRates, rateDate, rate) {
  const same = (existingRates || []).find(r => r.effective_date === rateDate);
  if (!same) return { action: 'create' };
  if (Number(same.rate) !== Number(rate)) return { action: 'update', id: same.exchange_rate_id, old: same.rate };
  return { action: 'skip' };
}

async function zohoToken(dc, prefix, fetchImpl) {
  const id = process.env[`${prefix}_CLIENT_ID`];
  const secret = process.env[`${prefix}_CLIENT_SECRET`];
  const refresh = process.env[`${prefix}_REFRESH_TOKEN`];
  if (!id || !secret || !refresh) throw new Error(`GitHub secrets ${prefix}_CLIENT_ID / ${prefix}_CLIENT_SECRET / ${prefix}_REFRESH_TOKEN are not all set`);
  const url = `https://accounts.zoho.${dc}/oauth/v2/token?` + new URLSearchParams({
    refresh_token: refresh, client_id: id, client_secret: secret, grant_type: 'refresh_token'
  });
  const res = await fetchImpl(url, { method: 'POST' });
  const body = await res.json();
  if (!body.access_token) throw new Error(`Zoho token refresh failed: ${JSON.stringify(body)}`);
  return body.access_token;
}

async function books(fetchImpl, dc, token, method, path, orgId, extra = '', json) {
  const url = `https://www.zohoapis.${dc}/books/v3${path}?organization_id=${orgId}${extra}`;
  const res = await fetchImpl(url, {
    method,
    headers: { Authorization: `Zoho-oauthtoken ${token}`, 'Content-Type': 'application/json' },
    body: json ? JSON.stringify(json) : undefined
  });
  const body = await res.json().catch(() => ({}));
  if (body.code !== 0) throw new Error(`${method} ${path} -> HTTP ${res.status} ${body.code ?? ''} ${body.message ?? ''}`.trim());
  return body;
}

export async function pushAll({ rateData, config, fetchImpl = fetch, today = dubaiToday() }) {
  const lines = [];
  const problems = [];
  const tokens = {};

  if (!rateData || rateData.ok !== true || !rateData.rateDate || !rateData.rates) {
    problems.push('rate.json is missing or invalid, nothing pushed');
    return { lines, problems };
  }
  const { rateDate, rates } = rateData;
  const age = daysBetween(rateDate, today);
  if (age > (config.staleAfterDays ?? 4)) {
    problems.push(`Latest CBUAE rate is ${age} days old (${rateDate}). Check the scrape step / CBUAE site.`);
  }

  for (const org of config.orgs) {
    const label = `${org.name} (${org.organizationId})`;
    try {
      const key = `${org.dc}|${org.credentials}`;
      tokens[key] = tokens[key] || await zohoToken(org.dc, org.credentials, fetchImpl);
      const token = tokens[key];
      const cur = await books(fetchImpl, org.dc, token, 'GET', '/settings/currencies', org.organizationId);

      for (const code of org.currencies) {
        const rate = rates[code];
        if (rate == null) { problems.push(`${label}: no CBUAE rate for ${code} in rate.json`); continue; }
        const c = (cur.currencies || []).find(x => x.currency_code === code);
        if (!c) { problems.push(`${label}: ${code} is not enabled in Zoho Books`); continue; }

        const list = await books(fetchImpl, org.dc, token, 'GET', `/settings/currencies/${c.currency_id}/exchangerates`, org.organizationId, `&from_date=${rateDate}`);
        const d = decide(list.exchange_rates, rateDate, rate);
        const body = { currency_id: c.currency_id, effective_date: rateDate, rate };

        if (d.action === 'create') {
          await books(fetchImpl, org.dc, token, 'POST', `/settings/currencies/${c.currency_id}/exchangerates`, org.organizationId, '', body);
          lines.push(`${label}: saved ${code} ${rate} effective ${rateDate}`);
        } else if (d.action === 'update') {
          await books(fetchImpl, org.dc, token, 'PUT', `/settings/currencies/${c.currency_id}/exchangerates/${d.id}`, org.organizationId, '', body);
          lines.push(`${label}: corrected ${code} for ${rateDate} from ${d.old} to ${rate}`);
        } else {
          const why = rateDate < today
            ? 'no new CBUAE rate since then (weekend/holiday or not yet published today)'
            : 'saved earlier today, no change';
          lines.push(`${label}: ${code} ${rate} for ${rateDate} already saved - ${why}`);
        }
      }
    } catch (e) {
      problems.push(`${label}: ${e.message}`);
    }
  }
  return { lines, problems };
}

async function main() {
  let rateData = null;
  try { rateData = JSON.parse(fs.readFileSync(RATE_FILE, 'utf8')); } catch (e) { /* handled in pushAll */ }
  const config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  const { lines, problems } = await pushAll({ rateData, config });

  const md = [
    `## CBUAE rate push - ${new Date().toISOString()}`,
    `CBUAE rate date: ${rateData?.rateDate ?? 'unknown'}`,
    '', ...lines.map(l => `- ${l}`),
    ...(problems.length ? ['', '### Problems', ...problems.map(p => `- ${p}`)] : [])
  ].join('\n');
  fs.writeFileSync(SUMMARY_FILE, md + '\n');
  console.log(md);
  if (problems.length) process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(err => { console.error(err); process.exit(1); });
}
