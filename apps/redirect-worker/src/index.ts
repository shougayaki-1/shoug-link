interface ReadStatement {
  bind(...values: string[]): ReadStatement;
  first<T>(): Promise<T | null>;
}

interface Env {
  CORE_DB: { prepare(sql: string): ReadStatement };
}

interface PublicLink {
  enabled: number;
  url_deleted_at: number | null;
  status: 'active' | 'paused' | 'deleted' | null;
  link_deleted_at: number | null;
  starts_at: number | null;
  expires_at: number | null;
  destination_url: string;
  query_policy: string;
}

const LOOKUP = `
  SELECT p.enabled, p.deleted_at AS url_deleted_at, l.status,
         l.deleted_at AS link_deleted_at, l.starts_at, l.expires_at,
         l.destination_url, l.query_policy
  FROM domains AS d
  JOIN public_urls AS p ON p.domain_id = d.id
  LEFT JOIN links AS l ON l.id = p.link_id
  WHERE d.hostname = ? AND d.status = 'active' AND d.verified_at IS NOT NULL
    AND p.normalized_slug = ?`;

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

function failure(request: Request, status: keyof typeof errors): Response {
  const headers = publicHeaders();
  headers.set('Content-Type', 'text/plain; charset=utf-8');
  if (status === 405) headers.set('Allow', 'GET, HEAD');
  return new Response(request.method === 'HEAD' ? null : errors[status], { status, headers });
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
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      url.port || url.hostname.endsWith('.') ||
      (host !== null && host.toLowerCase() !== url.hostname)
    ) {
      return failure(request, 404);
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return failure(request, 405);

    // A single ASCII path segment shares the reservation's case-insensitive slug contract.
    if (!/^\/[a-z0-9][a-z0-9_-]{0,63}$/i.test(url.pathname)) return failure(request, 404);
    const slug = url.pathname.slice(1).toLowerCase();

    try {
      const link = await env.CORE_DB.prepare(LOOKUP).bind(url.hostname, slug).first<PublicLink>();
      if (!link) return failure(request, 404);
      if (link.status === null) return failure(request, 503);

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
      const destination = parseDestination(link.destination_url);
      if (!destination) return failure(request, 503);

      // Include pending/disabled domains to prevent loops if they are activated later.
      const destinationHost = destination.hostname.replace(/\.+$/, '');
      const shortDomain = await env.CORE_DB.prepare('SELECT id FROM domains WHERE hostname = ?')
        .bind(destinationHost).first();
      if (shortDomain) return failure(request, 503);

      const headers = publicHeaders();
      headers.set('Location', destination.href);
      return new Response(null, { status: 302, headers });
    } catch {
      return failure(request, 503);
    }
  },
};
