# Garmin connector for Claude (personal, read-only)

A small Cloudflare Worker that lets Claude read **your own** Garmin Connect data (sleep, HRV,
resting heart rate, stress, Body Battery, workouts) through Garmin's official **Personal API**.
It runs on Cloudflare's free plan, only reads, and asks for a password that only you know before
Claude can connect.

**Everyone deploys their own copy.** There is no shared server: you run your own Worker, on your
own Cloudflare account, with your own Garmin key. Nobody else's data passes through it, and you
never hand your key to anyone.

> **Before you start:** read Garmin's Personal API terms when you create your key. Garmin
> describes the Personal API as being for an individual's own use, not for commercial apps that
> serve many users. This project is built for that: one person, one key, one Worker.
> Not affiliated with or endorsed by Garmin or Anthropic.

## Contents

- [What Claude can read](#what-claude-can-read)
- [What you need](#what-you-need)
- [Step 1. Create your Garmin key](#step-1-create-your-garmin-key)
- [Setup with the Cloudflare dashboard (no computer needed)](#setup-with-the-cloudflare-dashboard)
- [Setup with the command line (alternative)](#setup-with-the-command-line)
- [Add it to Claude](#add-it-to-claude)
- [Troubleshooting](#troubleshooting)
- [Keeping it working](#keeping-it-working)
- [Security](#security)
- [Costs and limits](#costs-and-limits)
- [How it works](#how-it-works)

## What Claude can read

Every tool is read-only. The Worker only sends GET requests to Garmin and can't change anything
in your account.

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

**What it can't read:** Garmin's Personal API doesn't offer Training Status, Training Load,
Training Readiness, VO2 max history, courses or planned workouts, so this connector can't either.
It can't write anything (no uploading workouts, no editing activities). What a field contains
depends on your watch.

## What you need

- A Garmin Connect account with your watch synced to it.
- A free [Cloudflare](https://dash.cloudflare.com) account.
- A free [GitHub](https://github.com) account (for the dashboard path).
- A Claude plan that lets you add custom connectors.
- About 20 minutes.

## Step 1. Create your Garmin key

You need this for either setup path.

1. Sign in at <https://connect.garmin.com> in a web browser. On a phone, use your browser's
   "Request desktop site" if the page looks cramped.
2. Open the Personal API Key page: <https://connect.garmin.com/app/settings/personalApiToken>
3. Choose **Create Key**, read Garmin's terms, and accept them if you're fine with them.
4. Pick an expiry. One year means the fewest renewals. Garmin emails you before it ends.
5. Choose **Create** and copy the key somewhere safe, such as your password manager. Garmin
   shows it only once. Treat it like a password: don't paste it into chats, email, issues or code.

Also pick an **owner password** now: at least 12 characters, not used anywhere else. Claude's
sign-in page asks for it once when you connect.

## Setup with the Cloudflare dashboard

This is the tested path. Cloudflare builds and deploys the code for you, so it works from a phone.

1. **Make your own copy of this repository** on GitHub: use **Fork** (or **Use this template**,
   if offered). A private copy is fine.
2. Sign in at <https://dash.cloudflare.com>. If asked to pick a `workers.dev` subdomain, pick any
   name you like.
3. Open **Workers & Pages**, choose **Create**, then **Import a repository**.
4. Connect GitHub when asked, allow Cloudflare to see your copy of the repository, and pick it.
5. Set the **project name** to `garmin-connector`. It has to match `"name"` in `wrangler.jsonc`.
   (To use a different name, change `"name"` in `wrangler.jsonc` in your copy first.)
6. Keep the default build and deploy settings and choose **Deploy**. Wait for the build to finish.
   The first deploy also creates the KV storage the Worker needs.
7. Open the new Worker, then **Settings > Variables and Secrets** and choose **Add**. Add two
   values, each with **Type: Secret**:
   - `GARMIN_API_KEY`: your Garmin key from step 1
   - `OWNER_PASSWORD`: your owner password (12+ characters)

   Use **Variables and Secrets** on the Worker itself, not the **Build** variables. Save, and
   choose **Deploy** if the dashboard asks. Leave the existing `GARMIN_REGION` variable as it is.
8. Your address is on the Worker's page, like `https://garmin-connector.YOUR-SUBDOMAIN.workers.dev`.
   Open it in a browser. It should say "Your Garmin connector is running".

Then [add it to Claude](#add-it-to-claude).

From now on, every push to your copy's main branch redeploys the Worker. Your secrets stay set.

## Setup with the command line

Use this if you'd rather deploy from a computer. You need Node.js 20 or newer.

```sh
git clone <your copy of this repository>
cd <folder>
npm install
npx wrangler login        # opens a browser to sign in to Cloudflare
npx wrangler deploy       # prints your https://garmin-connector.<subdomain>.workers.dev address
npx wrangler secret put GARMIN_API_KEY    # paste your Garmin key when asked
npx wrangler secret put OWNER_PASSWORD    # type your owner password (12+ characters)
```

Each `secret put` asks for the value and stores it encrypted in Cloudflare. It's never shown
again. Open your address to check it says "Your Garmin connector is running".

## Add it to Claude

1. In Claude, open **Settings** and find **Connectors** (some apps call it **Plugins** or
   **Connections**).
2. Choose **Add custom connector**.
3. Name: `Garmin`. URL: your address with `/mcp` on the end, for example
   `https://garmin-connector.YOUR-SUBDOMAIN.workers.dev/mcp`. Leave any advanced OAuth fields
   empty.
4. Choose **Add**, then **Connect**. Your sign-in page opens. Type your owner password and choose
   **Allow**.

Then ask Claude something like "What was my HRV trend over the last two weeks?"

Claude stays connected as long as it uses the connector at least once every 60 days. After that,
choose **Connect** again and type your owner password.

## Troubleshooting

| What you see | What it means and what to do |
| --- | --- |
| The sign-in page says **"Not set up yet"** | `OWNER_PASSWORD` is missing or shorter than 12 characters. Add or change it under the Worker's **Settings > Variables and Secrets** (type Secret), deploy again if asked, and reload. |
| Claude says **"The GARMIN_API_KEY secret is not set"** | The key isn't set as a runtime secret. `GARMIN_REGION` is a different, normal variable that's already there; it is not the key. Add `GARMIN_API_KEY` as its own value with type **Secret**. |
| You added secrets but nothing changed | Secrets must be under the Worker's **Variables and Secrets**, not the **Build** variables, and the Worker needs a deploy afterward. |
| **"Garmin refused the API key"** | The key expired, was deleted, or was pasted with extra characters. Create a new key and set `GARMIN_API_KEY` again. |
| **"Too many tries"** | After 10 wrong passwords in an hour, sign-in locks for the rest of that hour. |
| The build fails, or the address has a different name | The Cloudflare project name and `"name"` in `wrangler.jsonc` don't match. Make them the same. |
| **"CPU time exceeded"** on a big request | Ask for a shorter date range. See [Costs and limits](#costs-and-limits). |
| Something else | In the dashboard, open the Worker's **Logs**, or run `npx wrangler tail`. Logs show requests, not your health data. |

## Keeping it working

- **Garmin key renewal:** when Garmin emails that the key is expiring, create a new one (step 1)
  and replace `GARMIN_API_KEY` (dashboard, or `npx wrangler secret put GARMIN_API_KEY`). Nothing
  else changes.
- **Changing the owner password:** replace `OWNER_PASSWORD` the same way. Existing connections
  keep working; new ones need the new password.
- **Cutting off access:** delete the key on Garmin's Personal API Key page. Every token made from
  it stops working at once. You can also delete the Worker in the Cloudflare dashboard.
- **Updates:** if you forked this repository, pull in changes from upstream when you want them.
  Read what changed first; your Worker runs whatever is in your copy.

## Security

- **Your Garmin key lives only in an encrypted Cloudflare secret.** It's never in the code, the
  repository or Claude's chat. The Worker trades it for Garmin's 24-hour access token, which is
  cached in the Worker's own KV storage.
- **Only you can connect.** Claude connects with standard OAuth 2.1 (PKCE, with dynamic client
  registration or Client ID Metadata Documents). The sign-in page needs your owner password,
  which is compared in constant time, and locks after 10 wrong tries in an hour. Anyone who finds
  your Worker's address still can't read your data without that password.
- **Sign-in records are stored only as hashes** by Cloudflare's `workers-oauth-provider` library.
  Claude's access tokens last an hour; refresh tokens expire after 60 days without use.
- **Read-only.** Every tool only reads from Garmin.
- **Your data goes to Claude when you ask about it.** Whatever a tool returns becomes part of your
  Claude conversation, under your Claude account's data settings.
- **Never commit secrets.** `.dev.vars` (for local testing) is in `.gitignore`. Keep it that way.
- If you find a security problem, please report it privately to the repository owner rather than
  in a public issue.

## Costs and limits

- **Cloudflare:** the free plan allows 100,000 requests a day and 10 ms of CPU time per request,
  which is plenty for one person. If big date ranges ever fail with a "CPU time exceeded" error,
  use shorter ranges, or Cloudflare's paid Workers plan (about $5 a month).
- **Garmin:** the Personal API key is free. Garmin publishes no rate limits for it; the Worker
  reuses one access token for 24 hours to keep calls low.
- **Claude:** custom connectors need a Claude plan that supports them.

## How it works

- `src/index.ts`: routes, OAuth setup and the MCP endpoint at `/mcp`
- `src/auth.ts`: the owner-password sign-in page
- `src/garmin.ts`: the Garmin Personal API client and token cache
- `src/tools.ts`: the tools Claude sees
- `wrangler.jsonc`: Cloudflare settings. `GARMIN_REGION` is `global`; set it to `cn` only for
  accounts on Garmin's mainland China service.

Endpoint paths follow Garmin's Personal API as documented in the community OpenAPI snapshot at
[Likenttt/connect-personal-api-ts](https://github.com/Likenttt/connect-personal-api-ts). Garmin may
change them.

Local development: create `.dev.vars` with `GARMIN_API_KEY=...` and `OWNER_PASSWORD=...`, then run
`npm run dev`. `npm run check` type-checks the code.

## License

MIT. See [LICENSE](LICENSE).
