# cbuae-rate

Automatic daily import of the official Central Bank of the UAE (CBUAE) EUR/AED exchange rate into Zoho Books, for one or more Zoho Books organizations. Runs entirely in GitHub Actions, so it works on any Zoho Books plan with API access (no Books schedules or custom functions needed).

## How it works

1. **Scrape** (`scrape.js`): Monday to Friday at 18:30 Dubai time, with a retry at 20:30, a headless browser opens the CBUAE exchange-rates page and reads the EUR rate (USD and GBP are captured too) and CBUAE's "Last updated" date. It writes `public/rate.json` (latest) and adds the day to `public/history.json`.
2. **Push** (`push.js`): straight after, the rate is saved in every Zoho Books organization listed in `orgs.json`, with the CBUAE publication date as the effective date.
3. **Daily check**: every day at 10:00 Dubai time the push runs again without scraping, to catch up any org that failed and to check the rate is not stale.

## Weekends, public holidays and days without a new rate

CBUAE does not publish on weekends or UAE public holidays. On those days the rate date in `rate.json` stays the same, the push sees that date is already saved in Books and writes nothing. Zoho Books always uses the latest exchange rate on or before an invoice's date, so a Saturday or holiday invoice automatically gets the last published CBUAE rate.

If CBUAE has not published for more than `staleAfterDays` (default 4), an alert is raised. Long UAE holidays (such as Eid) can trigger this; it is informational and clears once CBUAE publishes again.

## Error handling and notifications

- A failed scrape never overwrites the last good rate. The push still runs with it.
- One organization failing does not stop the others.
- Any failure (scrape, token, Books API, stale rate) opens an issue labelled `rate-alert` in this repo (or comments on the open one) with the details and a link to the run, and marks the run failed so GitHub emails as well. Watch this repo (Watch > Custom > Issues) to get the alert emails.
- Each run's summary is shown on the Actions run page.

## Adding another Zoho Books organization

Add an entry to `orgs.json`:

```json
{ "name": "Client Org", "organizationId": "123456789", "dc": "com", "credentials": "ZOHO", "currencies": ["EUR"] }
```

- `organizationId`: Zoho Books > organization name (top right) > Manage. Or from the Books URL.
- `dc`: Zoho data centre of that account: `com`, `eu`, `in`, `com.au`, `jp`, `ca`, `sa`.
- `credentials`: secrets prefix. Orgs the same Zoho admin user can access share `ZOHO`. For an org under a different Zoho account, create a new API client there and add secrets with a new prefix (e.g. `CLIENTB_CLIENT_ID`, `CLIENTB_CLIENT_SECRET`, `CLIENTB_REFRESH_TOKEN`) and add those three to the `env:` of the "Push to Zoho Books" step in the workflow.

In each new org: enable EUR (Settings > Currencies) and turn off Exchange Rate Feeds so Books' own feed does not overwrite the CBUAE rate.

## One-time setup

1. **Zoho API client** (signed in as an Admin of the Books org): api-console.zoho.com > Add Client > Self Client > Create. On "Generate Code": scope `ZohoBooks.settings.ALL`, duration 10 minutes, choose the Books organization if asked, then exchange the code for a refresh token.
2. **GitHub secrets** (repo Settings > Secrets and variables > Actions): `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_REFRESH_TOKEN`.
3. **Zoho Books**: Settings > Currencies: EUR enabled, Exchange Rate Feeds off.
4. **Test**: Actions > "CBUAE rate to Zoho Books" > Run workflow. Then check Settings > Currencies > EUR in Books.

## Run locally

`npm install && npx playwright install chromium && npm test && npm run scrape && npm run push`
(push needs the three ZOHO_ environment variables).

Source: https://www.centralbank.ae/en/forex-eibor/exchange-rates/
