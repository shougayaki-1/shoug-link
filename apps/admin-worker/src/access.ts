import { isBearerAuthorization } from '@shoug-link/admin-contract/oauth';
export { accessKeys, validAccessConfig, verifyOwnerAssertion, type AccessConfig } from '@shoug-link/access';

export type AdminAudiences = {
  ACCESS_AUDIENCE?: string; WEB_ACCESS_AUDIENCE?: string; MCP_ACCESS_AUDIENCE?: string;
  WEB_API_ENABLED?: string; MCP_ENABLED?: string;
};

// Reject reused application IDs before key resolution or DB access. An
// external-only Worker can omit the audiences of disabled channels.
export function separateAudiences(env: AdminAudiences): boolean {
  const { ACCESS_AUDIENCE: api, WEB_ACCESS_AUDIENCE: web, MCP_ACCESS_AUDIENCE: mcp } = env;
  if (!api || (env.WEB_API_ENABLED === 'true' && !web) || (env.MCP_ENABLED === 'true' && (!mcp || !web))) return false;
  const configured = [api, web, mcp].filter(value => value !== undefined);
  return configured.every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)) &&
    new Set(configured).size === configured.length;
}

// Access admits the opaque Bearer token. Reject credentials for other channels
// before verifying the signed assertion, including on the Staging identity check.
export function externalAssertion(request: Request, origin: string):
  { assertion: string } | { error: 'external_client_only' | 'access_required' } {
  const headers = request.headers;
  if (headers.has('cookie') || headers.has('cf-access-client-id') || headers.has('cf-access-client-secret') ||
      headers.get('sec-fetch-site') === 'cross-site' || (headers.has('origin') && headers.get('origin') !== origin)) {
    return { error: 'external_client_only' };
  }
  const bearer = headers.get('authorization') ?? '';
  const assertion = headers.get('cf-access-jwt-assertion');
  if (!isBearerAuthorization(bearer) || !assertion) {
    return { error: 'access_required' };
  }
  return { assertion };
}
