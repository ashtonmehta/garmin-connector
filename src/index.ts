// Entry point: an OAuth-protected, read-only MCP server for your own Garmin data.
//
//   /mcp                      the MCP endpoint Claude talks to (needs a token)
//   /authorize                the owner-password page Claude opens when you connect
//   /token, /register         handled by the OAuth library
//   /.well-known/*            OAuth discovery, handled by the OAuth library
import { OAuthProvider } from '@cloudflare/workers-oauth-provider';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/cfworker-provider.js';
import { handleAuthorize, type AuthEnv } from './auth.js';
import { GarminClient, type GarminEnv } from './garmin.js';
import { registerTools } from './tools.js';

export type Env = GarminEnv & AuthEnv;

const mcpHandler = {
  async fetch(request: Request, env: Env): Promise<Response> {
    // Stateless: a fresh server per request, JSON responses, no sessions to keep.
    const server = new McpServer(
      { name: 'garmin-personal', version: '1.0.0' },
      {
        jsonSchemaValidator: new CfWorkerJsonSchemaValidator(),
        instructions:
          "Read-only access to the owner's own Garmin Connect data through Garmin's Personal API. Dates are calendar dates (YYYY-MM-DD) in the owner's local time. Say when a value is Garmin's estimate.",
      },
    );
    registerTools(server, new GarminClient(env));
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(request);
  },
};

const defaultHandler = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/authorize') return handleAuthorize(request, env);
    if (url.pathname === '/') {
      return new Response(`Your Garmin connector is running.\nAdd this address in Claude as a custom connector:\n${url.origin}/mcp\n`, {
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
    return new Response('Not found', { status: 404 });
  },
};

// The OAuth resource URL must equal the exact /mcp address, which depends on your
// workers.dev subdomain. Build the provider for the origin the request arrived on,
// so there is nothing to edit after the first deploy.
const providers = new Map<string, OAuthProvider<Env>>();

function providerFor(origin: string): OAuthProvider<Env> {
  let provider = providers.get(origin);
  if (!provider) {
    provider = new OAuthProvider<Env>({
      apiRoute: '/mcp',
      apiHandler: mcpHandler,
      defaultHandler,
      authorizeEndpoint: '/authorize',
      tokenEndpoint: '/token',
      clientRegistrationEndpoint: '/register',
      clientIdMetadataDocumentEnabled: true,
      scopesSupported: ['garmin:read', 'offline_access'],
      requiredScopes: ['garmin:read'],
      resourceMetadata: { resource: `${origin}/mcp`, resource_name: 'Garmin (personal)' },
      accessTokenTTL: 3600, // 1 hour; Claude refreshes it automatically
      refreshTokenTTL: 60 * 86400, // a sign-in lasts 60 days...
      refreshTokenIdleTTL: 60 * 86400, // ...and keeps renewing while Claude keeps using it
    });
    if (providers.size > 8) providers.clear();
    providers.set(origin, provider);
  }
  return provider;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.protocol !== 'https:') {
      return new Response('Use https.', { status: 400 });
    }
    return providerFor(url.origin).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
