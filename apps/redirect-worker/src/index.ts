import { unlock, dbTime, type Unlock } from './password.js';
import { evaluateRules, savedRules } from '@shoug-link/admin-contract/rules';
import { RULES_JSON } from '@shoug-link/core-db/rules';
import { requestContext } from './rule-context.js';
import { recordRedirect, type AnalyticsContext, type AnalyticsEnv } from './analytics.js';
import { invalidUsage, limitedRedirect, type UsageEnv, type UsageRow } from './usage-limit.js';

interface Env extends UsageEnv, AnalyticsEnv {
  REDIRECT_RULES_ENABLED?: string;
  REDIRECT_MAINTENANCE?: string;
}

interface PublicLink extends UsageRow {
  domain_id: string;
  rules_json: string;
  enabled: number;
  url_deleted_at: number | null;
  status: 'active' | 'paused' | 'deleted' | null;
  link_deleted_at: number | null;
  starts_at: number | null;
  query_policy: string;
}

const VERIFIED_DOMAIN = "d.hostname = ? AND d.status = 'active' AND d.verified_at IS NOT NULL";

const RESERVATION = `
  FROM domains AS d
  JOIN public_urls AS p ON p.domain_id = d.id
  LEFT JOIN links AS l ON l.id = p.link_id
  LEFT JOIN link_credentials AS credential ON credential.link_id = l.id
  LEFT JOIN link_usage_limits AS usage ON usage.link_id = l.id
  WHERE ${VERIFIED_DOMAIN}
    AND p.normalized_slug = ?`;

const LOOKUP = `
  SELECT p.id AS url_id, d.id AS domain_id, l.id AS link_id, ${RULES_JSON} AS rules_json, l.revision, p.enabled, p.deleted_at AS url_deleted_at,
         l.status, l.deleted_at AS link_deleted_at, l.starts_at, l.expires_at,
         credential.credential_revision, credential.hash_version,
         l.destination_url, l.query_policy, usage.max_count, usage.used_count, usage.requires_confirmation
  ${RESERVATION}`;

const CONFIRM_LOCATION = `
  SELECT 1 AS confirmed, l.id AS link_id, d.id AS domain_id
  ${RESERVATION}
    AND usage.link_id IS NULL
    AND ((?=0 AND credential.link_id IS NULL) OR
         (credential.credential_revision=? AND credential.hash_version=1 AND credential.credential_revision>0))
    AND (?=0 OR ?>${dbTime})
    AND p.id = ? AND l.revision = ? AND l.destination_url = ?
    AND l.status = 'active' AND l.query_policy = 'discard' AND l.deleted_at IS NULL
    AND p.enabled = 1 AND p.deleted_at IS NULL
    AND (l.starts_at IS NULL OR l.starts_at <= ?)
    AND (l.expires_at IS NULL OR l.expires_at > ?)
    AND ${RULES_JSON} = ?
    AND NOT EXISTS (SELECT 1 FROM domains WHERE hostname IN (?,?))`;

const errors = {
  400: '確認できませんでした。リンクを開き直してください。 / Confirmation failed. Please reopen the link.',
  404: 'リンクが見つかりません。 / Link not found.',
  405: 'このメソッドは使えません。 / Method not allowed.',
  410: 'このリンクは現在利用できません。 / This link is unavailable.',
  429: 'しばらく待ってリンクを開き直してください。 / Please wait and reopen the link.',
  503: '一時的に利用できません。 / Service temporarily unavailable.',
};

function publicHeaders(): Headers {
  return new Headers({
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  });
}

function plainText(request: Request, status: number, body: string): Response {
  const headers = publicHeaders();
  headers.set('Content-Type', 'text/plain; charset=utf-8');
  if (status === 429) headers.set('Retry-After', '60');
  if (status === 405) headers.set('Allow', 'GET, HEAD');
  return new Response(request.method === 'HEAD' ? null : body, { status, headers });
}

function failure(request: Request, status: keyof typeof errors): Response {
  return plainText(request, status, errors[status]);
}

function parseDestination(value: string): URL | null {
  if (value.length > 4096 || /[\u0000-\u0020\u007f\\]/.test(value)) {
    return null;
  }
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || authority.includes('@')) return null;
  const url = new URL(value);
  if (url.href.length > 4096) return null;
  return url;
}

export default {
  async fetch(request: Request, env: Env, ctx?: AnalyticsContext): Promise<Response> {
    const started = Date.now();
    const url = new URL(request.url);
    const host = request.headers.get('Host');
    if (
      url.protocol !== 'https:' ||
      url.port || url.hostname.endsWith('.') ||
      (host !== null && host.toLowerCase() !== url.hostname)
    ) {
      return failure(request, 404);
    }
    // Stop before reading a body, querying either database or consuming a grant.
    const maintenance = env.REDIRECT_MAINTENANCE;
    if (maintenance !== undefined && maintenance !== 'false') return failure(request, 503);

    const submission = request.method === 'POST'
      ? /^\/_\/(continue|unlock)\/([a-z0-9][a-z0-9_-]{0,63})$/.exec(url.pathname) : null;
    if (submission?.[1] === 'continue' && env.STRICT_LIMITS_ENABLED !== 'true') return failure(request, 405);
    if (submission?.[1] === 'unlock' && env.PASSWORD_PROTECTION_ENABLED !== 'true') return failure(request, 405);
    if (!submission && request.method !== 'GET' && request.method !== 'HEAD') return failure(request, 405);

    if (url.pathname === '/' || url.pathname === '/robots.txt') {
      try {
        const domain = await env.CORE_DB.prepare(
          `SELECT 1 AS verified FROM domains AS d WHERE ${VERIFIED_DOMAIN}`,
        ).bind(url.hostname).first<{ verified: number }>();
        if (domain?.verified !== 1) return failure(request, 404);
        const body = url.pathname === '/robots.txt'
          ? 'User-agent: *\nDisallow: /\n'
          : 'shoug-link — 短縮リンクの転送サービスです。 / Short link redirect service.\n';
        return plainText(request, 200, body);
      } catch {
        return failure(request, 503);
      }
    }

    // A single ASCII path segment shares the reservation's case-insensitive slug contract.
    if (!submission && !/^\/[a-z0-9][a-z0-9_-]{0,63}$/i.test(url.pathname)) return failure(request, 404);
    const slug = submission?.[2] ?? url.pathname.slice(1).toLowerCase();

    try {
      const link = await env.CORE_DB.prepare(LOOKUP).bind(url.hostname, slug).first<PublicLink>();
      if (!link) return failure(request, 404);
      if (link.status === null || link.revision === null) return failure(request, 503);

      const now = Date.now();
      if (
        link.enabled !== 1 || link.url_deleted_at !== null ||
        link.status !== 'active' || link.link_deleted_at !== null ||
        (link.starts_at !== null && now < link.starts_at) ||
        (link.expires_at !== null && now >= link.expires_at)
      ) {
        return failure(request, 410);
      }

      // Query forwarding and fallback are outside the ordinary redirect path.
      if (link.query_policy !== 'discard') return failure(request, 503);
      const fallback = parseDestination(link.destination_url);
      if (!fallback) return failure(request, 503);
      let destination=fallback;
      let ruleId:string|undefined;
      if (link.rules_json!=='[]') {
        // Never silently bypass a stored decision if execution is disabled
        // or the stored settings cannot be interpreted.
        if (link.credential_revision!==null || link.max_count!==null || env.REDIRECT_RULES_ENABLED!=='true') return failure(request,503);
        const rules=savedRules.parse(JSON.parse(link.rules_json));
        const index=evaluateRules(rules,requestContext(request,now));
        if (index!==null) {
          const selected=parseDestination(rules[index]!.destinationUrl);
          if (!selected) return failure(request,503);
          destination=selected;
          ruleId=rules[index]!.id;
        }
      }

      let unlocked: Unlock | undefined;
      if (link.credential_revision !== null) {
        if (submission && submission[1] !== 'unlock') return failure(request, 400);
        if (link.max_count !== null) {
          const unavailable = invalidUsage(env, link);
          if (unavailable) return failure(request, unavailable);
        }
        const result = await unlock(request, env, link, url.hostname, slug, publicHeaders());
        if (typeof result === 'number') return failure(request, result);
        if (result instanceof Response) return result;
        unlocked = result;
      } else if (submission?.[1] === 'unlock') {
        return failure(request, 400);
      }

      if (link.max_count !== null) {
        const result = await limitedRedirect(request, env, link, url.hostname, slug, destination, publicHeaders(), unlocked);
        if (typeof result === 'number') return failure(request, result);
        if (result.status===302 || result.status===303) {
          recordRedirect(request,env,link.link_id,link.domain_id,link.url_id,link.revision,started,result.status,undefined,ctx);
        }
        return result;
      }
      if (submission && !unlocked) return failure(request, 400);

      // Recheck the candidate and the loop guard in the same read, including all
      // reserved hosts. Do not emit an old Location if the candidate changed.
      const destinationHost = destination.hostname.replace(/\.+$/, '');
      const confirmationTime = Date.now();
      const confirmation = await env.CORE_DB.prepare(CONFIRM_LOCATION).bind(
        url.hostname, slug, unlocked?.credentialRevision ?? 0, unlocked?.credentialRevision ?? 0,
        unlocked?.expiresAt ?? 0, unlocked?.expiresAt ?? 0,
        link.url_id, link.revision, link.destination_url,
        confirmationTime, confirmationTime, link.rules_json,
        destinationHost, fallback.hostname.replace(/\.+$/, ''),
      ).first<{ confirmed: number; link_id: string; domain_id: string }>();
      if (confirmation?.confirmed !== 1) return failure(request, 503);

      // The confirmation parameters predate the D1 round trip.
      if (link.expires_at !== null && Date.now() >= link.expires_at) return failure(request, 410);

      if (unlocked && Date.now() >= unlocked.expiresAt) return failure(request, 400);
      const headers = publicHeaders();
      headers.set('Location', destination.href);
      const response = new Response(null, { status: unlocked ? 303 : 302, headers });
      recordRedirect(request, env, confirmation.link_id, confirmation.domain_id,
        link.url_id, link.revision, started, unlocked ? 303 : 302, ruleId, ctx);
      return response;
    } catch {
      return failure(request, 503);
    }
  },
};
