import { incrementRedirect, type AnalyticsD1 } from '@shoug-link/analytics-db';

// Ordered Analytics Engine columns. Extend by appending, never shift a field.
export interface RedirectPoint {
  indexes: [linkId: string];
  blobs: [
    domainId: string, publicUrlId: string, country: string, region: string,
    os: string, browser: string, device: string, referrerDomain: string,
    ruleId: string, dailyId: string, bot: string, schema: '1',
  ];
  doubles: [count: 1, elapsedMs: number, status: 302 | 303, revision: number];
}

export interface AnalyticsEnv {
  ANALYTICS_ENABLED?: string;
  ANALYTICS_DB?: AnalyticsD1;
  REDIRECT_ANALYTICS?: { writeDataPoint(point: RedirectPoint): void | Promise<void> };
  ANALYTICS_REFERRER_DOMAINS?: string;
}

export type AnalyticsContext = {waitUntil(task:Promise<void>):void};

interface EdgeMetadata {
  country?: string | null;
  regionCode?: string | null;
  verifiedBotCategory?: string;
}

const unknown = 'unknown';
const uuidV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const dnsName = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

// Never copy a caller-controlled hostname. Even a syntactically valid subdomain
// may contain an account identifier. Emit only configured attribution buckets.
function referrerDomain(value: string | null, configured?: string): string {
  if (!value || value.length > 4096 || !/^https?:\/\/[^/?#]/i.test(value) ||
      /[\u0000-\u0020\u007f\\]/.test(value)) return unknown;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.username || url.password || host.length > 253 || !dnsName.test(host)) return unknown;
    if (!configured || configured.length > 4096) return 'other';
    let best = 'other';
    for (const entry of configured.split(',')) {
      const domain = entry.trim().toLowerCase();
      if (domain.length > 253 || !dnsName.test(domain)) continue;
      if (host === domain) return domain;
      if (host.endsWith('.' + domain) && (best === 'other' || domain.length > best.length)) best = domain;
    }
    return best;
  } catch {
    return unknown;
  }
}

function classify(agent: string, cf?: EdgeMetadata) {
  const bot = cf?.verifiedBotCategory ? 'verified'
    : /bot\b|crawler|spider|headlesschrome|preview/i.test(agent) ? 'likely' : unknown;
  const os = /iPhone|iPad|iPod/i.test(agent) ? 'ios'
    : /Android/i.test(agent) ? 'android'
    : /Windows NT/i.test(agent) ? 'windows'
    : /Mac OS X/i.test(agent) ? 'macos'
    : /Linux/i.test(agent) ? 'linux' : unknown;
  const browser = /Edg(?:e|A|iOS)?\//i.test(agent) ? 'edge'
    : /Firefox\/|FxiOS\//i.test(agent) ? 'firefox'
    : /Chrome\/|CriOS\//i.test(agent) ? 'chrome'
    : /Version\/.*Safari\//i.test(agent) ? 'safari' : unknown;
  const device = /iPad|Tablet/i.test(agent) ? 'tablet'
    : /Mobile|iPhone|iPod/i.test(agent) ? 'mobile'
    : os === 'android' ? 'tablet'
    : browser !== unknown && ['windows', 'macos', 'linux'].includes(os) ? 'desktop' : unknown;
  return { bot, os, browser, device };
}

export function recordRedirect(
  request: Request & { cf?: EdgeMetadata },
  env: AnalyticsEnv,
  linkId: string, domainId: string, publicUrlId: string, revision: number, started: number,
  status: 302 | 303 = 302, ruleId?: string, ctx?: AnalyticsContext,
): void {
  try {
    if (request.method !== (status===303?'POST':'GET') || env.ANALYTICS_ENABLED !== 'true') return;
    const dataset = env.REDIRECT_ANALYTICS;
    if ((!dataset && !(env.ANALYTICS_DB && ctx)) || !Number.isSafeInteger(revision) || revision < 1 ||
        ![linkId, domainId, publicUrlId].every(id => typeof id === 'string' && uuidV7.test(id))) return;

    const cf = request.cf;
    const country = cf?.country && /^[A-Z]{2}$/.test(cf.country) && cf.country !== 'XX' ? cf.country : unknown;
    const region = country !== unknown && cf?.regionCode && /^[A-Z0-9]{1,3}$/.test(cf.regionCode)
      ? country + '-' + cf.regionCode : unknown;
    const agent = request.headers.get('User-Agent') ?? '';
    const { os, browser, device, bot } = classify(agent.length <= 1024 ? agent : '', cf);
    // Confirmation is posted from our own form, never attribute it as a referral.
    const referrer = status===303 ? unknown : referrerDomain(request.headers.get('Referer'), env.ANALYTICS_REFERRER_DOMAINS);

    // Both sinks consume only coarse, validated attributes. Never retry on
    // an uncertain result or log the request on failure.
    const point:RedirectPoint = {
      indexes: [linkId],
      blobs: [domainId, publicUrlId, country, region, os, browser, device, referrer,
        ruleId && uuidV7.test(ruleId) ? ruleId : unknown, unknown, bot, '1'],
      doubles: [1, Math.max(0, Date.now() - started), status, revision],
    };
    // A configured direct database is the only sink for this request. Roll
    // out without a dataset binding; the legacy dataset path remains opt-in.
    if (env.ANALYTICS_DB) {
      if (ctx) ctx.waitUntil(incrementRedirect(env.ANALYTICS_DB, {
        ...point,timestampMs:Date.now(),sampleInterval:1,
      }, dnsName.test(referrer) ? [referrer] : []).catch(()=>{}));
      return;
    }
    const pending = dataset?.writeDataPoint(point);
    if (pending) void pending.catch(() => {});
  } catch {
    // No analytics error may change a grant or reveal request/provider details.
  }
}
