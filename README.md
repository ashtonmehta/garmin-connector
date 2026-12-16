# Garmin connector for Claude (personal, read-only)

A small Cloudflare Worker that lets Claude read **your own** Garmin Connect data through
Garmin's official **Personal API**. It runs on Cloudflare's free plan, only reads, and asks
for a password that only you know before Claude can connect.

## What Claude can read

| Tool | What it returns | Range per call |
| --- | --- | --- |
| `garmin_daily_summaries` | Resting/min/max heart rate, steps, calories, intensity minutes, stress, Body Battery high/low | 92 days |
| `garmin_sleep` | One night: duration, stages, sleep score, overnight HRV, respiration, SpO2 | 1 night |
| `garmin_sleep_history` | Nightly sleep summaries | 31 days |
| `garmin_hrv` | One night: average, 7-day average, baseline, HRV status | 1 night |
| `garmin_hrv_history` | Daily HRV summaries | 31 days |
| `garmin_heart_rate` | Resting, min, max and 7-day resting average for one day | 1 day |
| `garmin_body_battery` | Daily Body Battery charged/drained/high/low | 31 days |
| `garmin_stress` | Daily stress | 28 days |
| `garmin_activities` | Workouts, filterable by date and type | up to 100 |
| `garmin_activity` | One workout in detail | 1 |
| `garmin_heart_rate_zones` | Your zone settings | – |
| `garmin_fitness_age` | Fitness age on a date | 1 day |

Garmin's Personal API doesn't offer Training Status, Training Load, Training Readiness,
VO2 max history, courses or workouts, so this connector can't either. What a field contains
depends on your watch.

## What you need

- A Garmin Connect account (the watch synced to it).
- A free Cloudflare account.
- A computer with Node.js 20 or newer (for the simplest path). A phone-only path is at the end.
- About 20 minutes.

## Step 1. Create your Garmin key

1. Sign in at <https://connect.garmin.com> in a web browser.
2. Open the Personal API Key page: <https://connect.garmin.com/app/settings/personalApiToken>
3. Choose **Create Key**, read Garmin's terms, and accept them if you're fine with them.
4. Pick an expiry. One year means fewest renewals. Garmin emails you about a week before it ends.
5. Choose **Create**, then copy the key somewhere safe for the next few minutes, such as your
   password manager. Garmin shows it only once. Treat it like a password: don't paste it into
   chats, email or code.

## Step 2. Get the code onto your computer

Download the `garmin-connector` folder (it's attached to this task) and open a terminal in it.
Then install its parts:

```sh
npm install
```

## Step 3. Sign in to Cloudflare

```sh
npx wrangler login
```

A browser window opens; sign in or create a free Cloudflare account and allow Wrangler.
If Cloudflare asks you to pick a `workers.dev` subdomain, pick any name you like.

## Step 4. Deploy

```sh
npx wrangler deploy
```

The first deploy also creates the storage it needs. At the end it prints your address, like
`https://garmin-connector.YOUR-NAME.workers.dev`. Keep it.

## Step 5. Add your two secrets

Each command asks you to paste the value; it's stored encrypted in Cloudflare and never shown again.

```sh
npx wrangler secret put GARMIN_API_KEY
```

Paste the Garmin key from step 1.

```sh
npx wrangler secret put OWNER_PASSWORD
```

Type a new password of at least 12 characters, one you don't use anywhere else. You'll type it
once when you connect Claude. After 10 wrong tries in an hour, the page locks for that hour.

Check it's up: open your address in a browser. It should say "Your Garmin connector is running".

## Step 6. Add it to Claude

1. In Claude, open **Settings > Plugins** (some apps call it **Connectors** or **Connections**).
2. Choose **Add custom connector**.
3. Name: `Garmin`. URL: your address with `/mcp` on the end, for example
   `https://garmin-connector.YOUR-NAME.workers.dev/mcp`. Leave the advanced OAuth fields empty.
4. Choose **Add**, then **Connect**. Your password page opens. Type your owner password and choose **Allow**.

Then ask Claude something like "What was my HRV trend over the last two weeks?"

Claude stays signed in as long as it uses the connector at least once every 60 days.

## Keeping it working

- **Garmin key renewal:** when Garmin emails that the key is expiring, create a new one (step 1)
  and run `npx wrangler secret put GARMIN_API_KEY` again. Nothing else changes.
- **Changing the owner password:** run `npx wrangler secret put OWNER_PASSWORD`. Existing
  connections keep working; new ones need the new password.
- **Cutting off access:** delete the key on Garmin's Personal API Key page. Every token made from
  it stops working at once. You can also delete the Worker in the Cloudflare dashboard.
- **Logs if something breaks:** `npx wrangler tail` shows live requests (not your data).

## Costs and limits

Cloudflare's free plan allows 100,000 requests a day and 10 ms of CPU time per request, which is
plenty for one person. If big date ranges ever fail with a "CPU time exceeded" error, use shorter
ranges or Cloudflare's $5/month paid plan.

## Phone-only path (from a browser, not tested yet)

This uses your private GitHub repository `ashtonmehta/garmin-comnector`, which holds this code,
and lets Cloudflare build it for you, so you need no computer.

1. Create your Garmin key (step 1 above). Garmin's settings page works in a phone browser; if it
   looks cramped, use your browser's "Request desktop site".
2. Sign in at <https://dash.cloudflare.com> (create a free account if needed).
3. Open **Workers & Pages**, choose **Create**, then **Import a repository**.
4. Connect GitHub when asked, allow Cloudflare to see the `garmin-comnector` repository, and pick it.
5. Set the project name to `garmin-connector` (it has to match the name in `wrangler.jsonc`, even
   though the repository is spelled `garmin-comnector`) and
   keep the default build and deploy settings. Choose **Deploy** and wait for the build to finish.
6. Open the new Worker, then **Settings > Variables and Secrets > Add**. Add two values with
   **Type: Secret**: `GARMIN_API_KEY` (your Garmin key) and `OWNER_PASSWORD` (a new password of
   12+ characters). Save, and deploy again if the dashboard asks.
7. Your address is shown on the Worker's page, like `https://garmin-connector.YOUR-NAME.workers.dev`.
   Open it to check it says "Your Garmin connector is running", then continue from step 6 above.

## How it's protected

- The Garmin key lives only in an encrypted Worker secret. It's exchanged for Garmin's 24-hour
  access token, which is cached in the Worker's own KV storage.
- Claude connects with standard OAuth 2.1 (PKCE, dynamic registration or Client ID Metadata
  Documents). The sign-in page needs your owner password, compared in constant time.
- Sign-in records are stored only as hashes by Cloudflare's `workers-oauth-provider` library.
- Every tool is read-only: the Worker only sends GET requests to Garmin.

## Files

- `src/index.ts`: routes, OAuth setup and the MCP endpoint
- `src/auth.ts`: the owner-password sign-in page
- `src/garmin.ts`: the Garmin Personal API client and token cache
- `src/tools.ts`: the tools Claude sees
- `wrangler.jsonc`: Cloudflare settings
