import { evaluateRules, savedRules } from '@shoug-link/admin-contract/rules';
import { RULES_JSON } from '@shoug-link/core-db/rules';
import { requestContext } from './rule-context.js';

interface ReadStatement {
  bind(...values: (string | number)[]): ReadStatement;
  first<T>(): Promise<T | null>;
}

interface Env {
  REDIRECT_RULES_ENABLED?: string;
  CORE_DB: { prepare(sql: string): ReadStatement };
}

interface PublicLink {
  link_id: string;
  rules_json: string;
  url_id: string;
  revision: number | null;
  enabled: number;
  url_deleted_at: number | null;
  status: 'active' | 'paused' | 'deleted' | null;
  link_deleted_at: number | null;
  starts_at: number | null;
  expires_at: number | null;
  destination_url: string;
  query_policy: string;
}

const VERIFIED_DOMAIN = "d.hostname = ? AND d.status = 'active' AND d.verified_at IS NOT NULL";

const RESERVATION = `
  FROM domains AS d
  JOIN public_urls AS p ON p.domain_id = d.id
  LEFT JOIN links AS l ON l.id = p.link_id
  WHERE ${VERIFIED_DOMAIN}
    AND p.normalized_slug = ?`;

const LOOKUP = `
  SELECT p.id AS url_id, l.id AS link_id, ${RULES_JSON} AS rules_json, l.revision, p.enabled, p.deleted_at AS url_deleted_at,
         l.status, l.deleted_at AS link_deleted_at, l.starts_at, l.expires_at,
         l.destination_url, l.query_policy
  ${RESERVATION}`;

const CONFIRM_LOCATION = `
  SELECT 1 AS confirmed
  ${RESERVATION}
    AND p.id = ? AND l.revision = ? AND l.destination_url = ?
    AND l.status = 'active' AND l.query_policy = 'discard' AND l.deleted_at IS NULL
    AND p.enabled = 1 AND p.deleted_at IS NULL
    AND (l.starts_at IS NULL OR l.starts_at <= ?)
    AND (l.expires_at IS NULL OR l.expires_at > ?)
    AND ${RULES_JSON} = ?
    AND NOT EXISTS (SELECT 1 FROM domains WHERE hostname IN (?,?))`;

const errors = {
  404: 'リンクが見つかりません。 / Link not found.',
  405: 'このメソッドは使えません。 / Method not allowed.',
  410: 'このリンクは現在利用できません。 / This link is unavailable.',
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
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const host = request.headers.get('Host');
    if (
      url.protocol !== 'https:' ||
      url.port || url.hostname.endsWith('.') ||
      (host !== null && host.toLowerCase() !== url.hostname)
    ) {
      return failure(request, 404);
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return failure(request, 405);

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
    if (!/^\/[a-z0-9][a-z0-9_-]{0,63}$/i.test(url.pathname)) return failure(request, 404);
    const slug = url.pathname.slice(1).toLowerCase();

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
      if (link.rules_json!=='[]') {
        // Never silently bypass a stored decision if execution is disabled
        // or the stored settings cannot be interpreted.
        if (env.REDIRECT_RULES_ENABLED!=='true') return failure(request,503);
        const rules=savedRules.parse(JSON.parse(link.rules_json));
        const index=evaluateRules(rules,requestContext(request,now));
        if (index!==null) {
          const selected=parseDestination(rules[index]!.destinationUrl);
          if (!selected) return failure(request,503);
          destination=selected;
        }
      }

      // Recheck the candidate and the loop guard in the same read, including all
      // reserved hosts. Do not emit an old Location if the candidate changed.
      const destinationHost = destination.hostname.replace(/\.+$/, '');
      const confirmationTime = Date.now();
      const confirmation = await env.CORE_DB.prepare(CONFIRM_LOCATION).bind(
        url.hostname, slug, link.url_id, link.revision, link.destination_url,
        confirmationTime, confirmationTime, link.rules_json,
        destinationHost, fallback.hostname.replace(/\.+$/, ''),
      ).first<{ confirmed: number }>();
      if (confirmation?.confirmed !== 1) return failure(request, 503);

      // The confirmation parameters predate the D1 round trip.
      if (link.expires_at !== null && Date.now() >= link.expires_at) return failure(request, 410);

      const headers = publicHeaders();
      headers.set('Location', destination.href);
      return new Response(null, { status: 302, headers });
    } catch {
      return failure(request, 503);
    }
  },
};
