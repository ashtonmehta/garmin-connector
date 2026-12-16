// A small read-only client for Garmin's official Connect Personal API.
// The API key is exchanged for a 24-hour access token (a JWT), which is cached in KV
// so every Worker instance shares it. The key itself never leaves the Worker secret.

export interface GarminEnv {
  GARMIN_API_KEY: string;
  GARMIN_REGION?: string;
  OAUTH_KV: KVNamespace;
}

const BASE_URLS: Record<string, string> = {
  global: 'https://personal.connectapi.garmin.com',
  cn: 'https://personal.connectapi.garmin.cn',
};
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
const TOKEN_CACHE_KEY = 'garmin:access-token';

export class GarminError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

export type Query = Record<string, string | number | boolean | undefined>;

export class GarminClient {
  private readonly baseUrl: string;
  private memoryToken: { value: string; expiresAt: number } | undefined;

  constructor(private readonly env: GarminEnv) {
    const region = env.GARMIN_REGION || 'global';
    const base = BASE_URLS[region];
    if (!base) throw new GarminError(`Unknown GARMIN_REGION "${region}". Use "global" or "cn".`);
    this.baseUrl = base;
  }

  /** GET a JSON resource. `path` is a fixed path from this code, never user input. */
  async get(path: string, query: Query = {}): Promise<unknown> {
    const url = new URL(path, this.baseUrl);
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    }
    let token = await this.token();
    let res = await this.fetchWith(url, token);
    if (res.status === 401) {
      // Token revoked or expired early: get a fresh one once.
      token = await this.token(true);
      res = await this.fetchWith(url, token);
    }
    if (res.status === 204) return null;
    if (!res.ok) {
      const text = (await res.text()).slice(0, 300);
      throw new GarminError(describeStatus(res.status, text), res.status);
    }
    const type = res.headers.get('content-type') || '';
    if (!type.includes('json')) {
      const text = await res.text();
      return text.length ? text.slice(0, 2000) : null;
    }
    return res.json();
  }

  private fetchWith(url: URL, token: string): Promise<Response> {
    return reach(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      redirect: 'manual',
    });
  }

  private async token(forceNew = false): Promise<string> {
    const now = Date.now();
    if (!forceNew) {
      if (this.memoryToken && this.memoryToken.expiresAt - 60_000 > now) return this.memoryToken.value;
      const cached = await this.env.OAUTH_KV.get<{ value: string; expiresAt: number }>(TOKEN_CACHE_KEY, 'json');
      if (cached && cached.expiresAt - 60_000 > now) {
        this.memoryToken = cached;
        return cached.value;
      }
    }
    if (!this.env.GARMIN_API_KEY) {
      throw new GarminError('The GARMIN_API_KEY secret is not set on this Worker. Add it in the Cloudflare dashboard (Worker > Settings > Variables and Secrets, type Secret) or run: npx wrangler secret put GARMIN_API_KEY');
    }
    const res = await reach(new URL(TOKEN_PATH, this.baseUrl), {
      method: 'POST',
      headers: { Authorization: `ApiKey ${this.env.GARMIN_API_KEY.trim()}`, Accept: '*/*' },
      redirect: 'manual',
    });
    if (!res.ok) {
      throw new GarminError(
        res.status === 401 || res.status === 403
          ? 'Garmin refused the API key. It may have expired or been deleted. Create a new key in Garmin Connect and set GARMIN_API_KEY again (Cloudflare dashboard: Worker > Settings > Variables and Secrets, or npx wrangler secret put GARMIN_API_KEY).'
          : `Garmin's token service answered ${res.status}.`,
        res.status,
      );
    }
    const raw = (await res.text()).trim();
    const value = extractToken(raw);
    const expiresAt = jwtExpiry(value) ?? now + 23 * 3600_000;
    this.memoryToken = { value, expiresAt };
    const ttlSeconds = Math.max(60, Math.floor((expiresAt - now) / 1000) - 60);
    await this.env.OAUTH_KV.put(TOKEN_CACHE_KEY, JSON.stringify(this.memoryToken), { expirationTtl: ttlSeconds });
    return value;
  }
}

async function reach(url: URL, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    throw new GarminError('Could not reach Garmin just now. Try again in a minute.');
  }
}

/** Garmin returns the token as plain text; accept a JSON wrapper too, just in case. */
function extractToken(raw: string): string {
  if (raw.startsWith('{')) {
    try {
      const body = JSON.parse(raw) as Record<string, unknown>;
      const candidate = body.access_token ?? body.accessToken ?? body.token;
      if (typeof candidate === 'string' && candidate) return candidate;
    } catch {
      /* fall through */
    }
    throw new GarminError("Garmin's token response was not in the expected format.");
  }
  if (!raw || /\s/.test(raw)) throw new GarminError("Garmin's token response was not in the expected format.");
  return raw.replace(/^"|"$/g, '');
}

function jwtExpiry(token: string): number | undefined {
  const parts = token.split('.');
  if (parts.length !== 3) return undefined;
  try {
    const json = atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'));
    const exp = (JSON.parse(json) as { exp?: unknown }).exp;
    return typeof exp === 'number' ? exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

function describeStatus(status: number, body: string): string {
  if (status === 400) return `Garmin rejected the request (400). Check the dates or range. ${body}`;
  if (status === 403) return 'Garmin says this data is not available for your account or device (403).';
  if (status === 404) return 'Garmin has no data for that request (404).';
  if (status === 429) return 'Garmin is rate limiting requests (429). Try again in a few minutes.';
  return `Garmin answered ${status}. ${body}`;
}
