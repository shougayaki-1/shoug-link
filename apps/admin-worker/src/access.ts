import { isBearerAuthorization } from '@shoug-link/admin-contract/oauth';
export { accessKeys, validAccessConfig, verifyOwnerAssertion, type AccessConfig } from '@shoug-link/access';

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
