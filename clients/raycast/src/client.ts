import { createHash } from 'node:crypto';
import { open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { environment, OAuth } from '@raycast/api';
import { authorizationUrl, challenge, raycastQuickLinks, type Profile, type TokenStore } from '@shoug-link/quick-links';
import source from '../.generated/profile.json';

const metadata = source as Profile | null;

function client(p: Profile) {
  const oauth = new OAuth.PKCEClient({
    providerName:'shoug-link',
    providerId:createHash('sha256').update(JSON.stringify(p)).digest('hex'),
    providerIcon:'link-512.png',
    redirectMethod:OAuth.RedirectMethod.AppURI,
  });
  const store: TokenStore = {
    async exclusive(operation) {
      // Separate commands can run in different hosts. Never write a token to the sentinel.
      const path = join(environment.supportPath, 'session.lock');
      const lock = await open(path, 'wx', 0o600);
      try { return await operation(); }
      finally { await lock.close(); await unlink(path); }
    },
    async load() {
      const value = await oauth.getTokens();
      if (!value) return null;
      return {
        accessToken:value.accessToken, refreshToken:value.refreshToken,
        expiresAt:value.updatedAt.getTime() + (value.expiresIn ?? 0)*1000,
      };
    },
    async save(value) {
      const expiresIn = Math.floor((value.expiresAt - Date.now())/1000);
      if (expiresIn <= 0) throw new Error('expired');
      await oauth.setTokens({accessToken:value.accessToken,refreshToken:value.refreshToken,expiresIn});
    },
    async clear() { await oauth.removeTokens(); },
  };

  async function authorize() {
    // Raycast owns the state check on redirect. Keep its exact state and PKCE verifier.
    for (let attempt=0; attempt<8; attempt++) {
      const request = await oauth.authorizationRequest({
        endpoint:p.authorizationEndpoint, clientId:p.clientId, scope:'', extraParameters:{resource:p.resource},
      });
      if (request.clientId !== p.clientId || await challenge(request.codeVerifier) !== request.codeChallenge)
        throw new Error('invalid-proof');
      if (!/^[A-Za-z0-9]/.test(request.codeChallenge)) continue;
      const url = authorizationUrl(p, request.redirectURI, request.state, request.codeChallenge);
      const response = await oauth.authorize({url});
      return {code:response.authorizationCode,verifier:request.codeVerifier};
    }
    throw new Error('invalid-proof');
  }

  return raycastQuickLinks(p,store,authorize);
}

export const run = metadata && client(metadata);
