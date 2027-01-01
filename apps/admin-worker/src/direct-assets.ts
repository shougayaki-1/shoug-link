import { accessOwnerCurrent } from '@shoug-link/core-db';
import { linkId } from '@shoug-link/admin-contract/links';
import type { JWTVerifyGetKey } from 'jose';
import { accessKeys, separateAudiences, validAccessConfig, verifyOwnerAssertion } from './access.js';
import api, { stagingDocument } from './index.js';
import { matchingWebCookie } from './web-session.js';

type Asset = { contentType: string; text: string } | { contentType: 'image/png'; base64: string };

const headers = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  // MUI/Emotion injects styles and React uses style attributes. Scripts stay external.
  'Content-Security-Policy': "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; " +
    "script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; " +
    "manifest-src 'self'; worker-src 'none'",
};

function deny(status: number) {
  return new Response(null, {status, headers});
}

// The generated entry supplies only build-time files. Verification keys can be
// supplied by offline tests, never through an HTTP request or Worker binding.
export function createDirectWorker(assets: ReadonlyMap<string, Asset>, getKey?: JWTVerifyGetKey): typeof api {
  // Only serve a document for routes actually included in this build.
  // API and arbitrary unknown paths must never fall back to the Web shell.
  const documents = new Set(['/']);
  for (const file of assets.keys()) {
    if (/^\/assets\/AnalyticsPage-[\w-]+\.js$/.test(file)) documents.add('/analytics');
    if (/^\/assets\/HealthPage-[\w-]+\.js$/.test(file)) documents.add('/health');
    if (/^\/assets\/WebhooksPage-[\w-]+\.js$/.test(file)) documents.add('/integrations/webhooks');
    if (/^\/assets\/ApprovalPage-[\w-]+\.js$/.test(file)) documents.add('/approvals');
  }
  function isDocument(path: string) {
    if(/^\/approvals\/[a-f0-9-]{36}$/.test(path))return documents.has('/approvals')&&linkId.safeParse(path.slice(11)).success;
    const detail = /^\/links\/([^/]+)\/(analytics|health)$/.exec(path);
    return detail ? documents.has('/'+detail[2]) && linkId.safeParse(detail[1]).success : documents.has(path);
  }
  return {
    async fetch(request, env, ctx) {
      const url = new URL(request.url);
      if (url.pathname === stagingDocument || url.pathname.startsWith('/api/') || url.pathname.startsWith('/internal/api/')) {
        return api.fetch(request, env, ctx);
      }
      if (env.WEB_API_ENABLED !== 'true' || !env.CORE_DB || !env.ADMIN_ORIGIN || !env.ACCESS_ISSUER ||
          !env.ACCESS_OWNER_SUBJECT || !env.WEB_ACCESS_AUDIENCE || !separateAudiences(env) ||
          !/^[a-f0-9]{64}$/.test(env.WEB_CSRF_SECRET ?? '')) {
        return deny(503);
      }
      const config = {origin:env.ADMIN_ORIGIN, issuer:env.ACCESS_ISSUER, audience:env.WEB_ACCESS_AUDIENCE,
        ownerSubject:env.ACCESS_OWNER_SUBJECT};
      if (!validAccessConfig(config)) return deny(503);
      if (url.origin !== config.origin) return deny(404);
      if (request.method !== 'GET' && request.method !== 'HEAD') return deny(405);
      if (ctx?.access?.aud !== config.audience) return deny(401);
      const origin = request.headers.get('origin');
      if (origin !== null && origin !== config.origin) return deny(403);
      if (request.headers.has('service-worker') || request.headers.get('sec-fetch-dest') === 'serviceworker') {
        return deny(403);
      }
      const assertion = matchingWebCookie(request);
      if (!assertion) return deny(403);
      const asset = assets.get(isDocument(url.pathname) ? '/index.html' : url.pathname);
      if (!asset) return deny(404);
      try {
        const owner = await verifyOwnerAssertion(assertion, config, getKey ?? accessKeys(config.issuer));
        if (!owner) return deny(401);
        const principal = await env.CORE_DB.prepare(`SELECT a.id FROM principals a
          JOIN principal_permissions p ON p.principal_id=a.id AND p.permission='links:read'
          WHERE a.enabled=1 AND a.type='owner' AND a.external_issuer=? AND a.external_subject=?
            AND CAST(strftime('%s','now') AS INTEGER) < ?`)
          .bind(owner.issuer, owner.subject, owner.expiresAtSeconds).first();
        if (!accessOwnerCurrent(owner)) return deny(401);
        if (!principal) return deny(403);
        const body = request.method === 'HEAD' ? null : 'text' in asset ? asset.text
          : Uint8Array.from(atob(asset.base64), ch => ch.charCodeAt(0));
        return new Response(body, {headers:{...headers, 'Content-Type':asset.contentType}});
      } catch {
        return deny(503);
      }
    },
  };
}
