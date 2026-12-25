import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import type { JWTVerifyGetKey } from 'jose';
import { accessOwnerCurrent } from '@shoug-link/core-db';
import type { AccessOwner } from '@shoug-link/core-db';

export type AccessConfig = { issuer: string; audience: string; origin: string; ownerSubject: string };

export function validAccessConfig(config: AccessConfig): boolean {
  if (!/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/.test(config.issuer) ||
    !/^[a-f0-9]{64}$/.test(config.audience) || !/^[\w-]{1,128}$/.test(config.ownerSubject)) return false;
  try {
    const origin = new URL(config.origin);
    return origin.protocol === 'https:' && origin.origin === config.origin && origin.port === '' &&
      !origin.hostname.endsWith('.workers.dev') && origin.origin !== config.issuer;
  } catch { return false; }
}

let cached: {issuer: string; getKey: JWTVerifyGetKey} | undefined;
export function accessKeys(issuer: string): JWTVerifyGetKey {
  if (!cached || cached.issuer !== issuer) {
    cached = {issuer, getKey:createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer))};
  }
  return cached.getKey;
}

// Opaque OAuth access tokens are admitted by Access; never decode them as JWTs.
// Worker independently verifies the application assertion against fixed deployment settings.
export async function verifyOwnerAssertion(jwt: string, config: AccessConfig, getKey: JWTVerifyGetKey): Promise<AccessOwner | null> {
  if (jwt.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(jwt)) return null;
  try {
    const {payload} = await jwtVerify(jwt, getKey, {
      algorithms:['RS256'], issuer:config.issuer, audience:config.audience,
      subject:config.ownerSubject, requiredClaims:['exp','sub'],
    });
    const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (audiences.length !== 1 || audiences[0] !== config.audience || payload.type !== 'app' ||
      payload.sub !== config.ownerSubject || typeof payload.exp!=='number') return null;
    const owner={issuer:config.issuer,subject:config.ownerSubject,expiresAtSeconds:payload.exp};
    return accessOwnerCurrent(owner)?owner:null;
  } catch (error) {
    if (error instanceof errors.JWTExpired || error instanceof errors.JWTClaimValidationFailed ||
      error instanceof errors.JWTInvalid || error instanceof errors.JWSInvalid ||
      error instanceof errors.JWSSignatureVerificationFailed || error instanceof errors.JOSEAlgNotAllowed ||
      error instanceof errors.JWKSNoMatchingKey) return null;
    throw error;
  }
}
