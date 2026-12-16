// The sign-in page Claude opens when you connect it. It asks for OWNER_PASSWORD, a Worker
// secret only you know, so nobody else who finds this Worker's address can connect to it.
import { AuthorizationError, CimdFetchError, type ConsentDescription, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';

export interface AuthEnv {
  OWNER_PASSWORD: string;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
}

const MAX_FAILURES_PER_HOUR = 10;
const SCOPES = ['garmin:read', 'offline_access'];

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export async function handleAuthorize(request: Request, env: AuthEnv): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  try {
    if (!env.OWNER_PASSWORD || env.OWNER_PASSWORD.length < 12) {
      return page('Not set up yet', '<p>This connector needs an owner password of at least 12 characters before Claude can connect.</p>' +
          '<p>In the Cloudflare dashboard, open this Worker, then <b>Settings &gt; Variables and Secrets &gt; Add</b>. ' +
          'Name it <code>OWNER_PASSWORD</code>, choose type <b>Secret</b>, save, and deploy again if asked. ' +
          'Or run <code>npx wrangler secret put OWNER_PASSWORD</code>.</p>' +
          '<p>Set it as a runtime secret, not a build variable. Then reload this page.</p>', 503);
    }

    if (request.method === 'GET') {
      const authRequest = await oauth.parseAuthRequest(request);
      const details = await oauth.describeConsent(authRequest);
      const consent = await oauth.beginConsent(authRequest);
      consent.headers.set('Content-Type', 'text/html; charset=utf-8');
      return new Response(consentPage(details, consent.handle), { headers: consent.headers });
    }

    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });

    const form = await request.formData();
    const handle = String(form.get('handle') ?? '');

    if (form.get('decision') !== 'approve') {
      const denied = await oauth.denyConsent(request, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }

    const lockKey = `owner-pw-failures:${new Date().toISOString().slice(0, 13)}`;
    const failures = Number((await env.OAUTH_KV.get(lockKey)) ?? '0');
    if (failures >= MAX_FAILURES_PER_HOUR) {
      return page('Too many tries', '<p>Too many wrong passwords this hour. Wait an hour and connect again from Claude.</p>', 429);
    }

    if (!(await samePassword(String(form.get('password') ?? ''), env.OWNER_PASSWORD))) {
      await env.OAUTH_KV.put(lockKey, String(failures + 1), { expirationTtl: 3600 });
      // Show the same form again (same one-time handle, which is still unused).
      const authRequest = await oauth.parseAuthRequest(new Request(request.url, { method: 'GET' }));
      const details = await oauth.describeConsent(authRequest);
      return new Response(consentPage(details, handle, 'That password is not right. Try again.'), {
        status: 401,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-store' },
      });
    }

    const approved = await oauth.approveConsent(request, handle, { scope: SCOPES });
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: 'owner',
      metadata: { label: 'Garmin connector owner' },
      scope: approved.request.scope,
      props: { userId: 'owner' },
    });
    approved.headers.set('Location', redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) {
      return Response.redirect(error.redirectTo, 302);
    }
    if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
      const message = error instanceof AuthorizationError ? error.description : 'This app could not be verified.';
      return page('Could not continue', `<p>${escape(message ?? 'This sign-in link expired.')}</p><p>Close this window and connect again from Claude.</p>`, 400);
    }
    throw error;
  }
}

/** Constant-time comparison of SHA-256 digests, so timing reveals nothing about the password. */
async function samePassword(given: string, expected: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(given)),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

function consentPage(details: ConsentDescription, handle: string, error?: string): string {
  const name = escape(details.clientName);
  const origin = details.clientDomain
    ? `Published by <strong>${escape(details.clientDomain)}</strong>.`
    : 'This app registered itself, so its name is not verified.';
  const loopback = details.redirectIsLoopback
    ? '<p class="warn">This sends access to an app on your own computer. Continue only if you just started connecting from it.</p>'
    : '';
  return shell(
    `Connect ${name}`,
    `<h1>Let ${name} read your Garmin data?</h1>
<p>${origin} Access goes to <strong>${escape(details.redirectHost)}</strong>.</p>
${loopback}
<p>It can only read: sleep, HRV, heart rate, stress, Body Battery and activities. It cannot change anything.</p>
${error ? `<p class="warn">${escape(error)}</p>` : ''}
<form method="post">
  <input type="hidden" name="handle" value="${escape(handle)}">
  <label for="password">Owner password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
  <div class="row">
    <button name="decision" value="approve" type="submit">Allow</button>
    <button name="decision" value="deny" type="submit" formnovalidate class="secondary">Deny</button>
  </div>
</form>`,
  );
}

function page(title: string, body: string, status: number): Response {
  return new Response(shell(title, `<h1>${escape(title)}</h1>${body}`), {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-store' },
  });
}

function shell(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
body{font:16px/1.5 system-ui,sans-serif;max-width:28rem;margin:3rem auto;padding:0 1rem;color:#1a1a1a}
h1{font-size:1.35rem}label{display:block;margin-top:1rem;font-weight:600}
input[type=password]{width:100%;padding:.6rem;font-size:1rem;margin-top:.3rem;box-sizing:border-box}
.row{display:flex;gap:.6rem;margin-top:1rem}button{padding:.6rem 1.2rem;font-size:1rem;cursor:pointer}
.secondary{background:none;border:1px solid #999}.warn{color:#a40000}code{word-break:break-all}
@media (prefers-color-scheme:dark){body{background:#161616;color:#eee}}
</style></head><body>${body}</body></html>`;
}
