export type OutboundPurpose = 'ogp' | 'health' | 'webhook';

type BlockReason = 'configuration' | 'redirect-limit' | 'invalid-url' | 'blocked-host'
  | 'downgrade' | 'loop';

export type Inspection =
  | { status: 'blocked'; reason: BlockReason; hop: number }
  | { status: 'connection-unverified' };

const specialHosts = [
  'localhost', 'local', 'localdomain', 'internal', 'home.arpa', 'lan', 'onion',
  'invalid', 'test', 'example', 'metadata.google.internal', 'instance-data.ec2.internal',
];

// WHATWG URL normalizes alternate IPv4 spellings to dotted decimal. Reject
// every IP literal for this first stage, including IPv6 and mapped addresses.
function dnsName(hostname: string): boolean {
  return hostname.length <= 253 && hostname.includes('.') &&
    !/^\d+(?:\.\d+){3}$/.test(hostname) &&
    hostname.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

function parseHop(value: string, base?: URL): URL | null {
  if (!value || value.length > 4096 || /[\u0000-\u0020\u007f\\]/.test(value)) return null;
  // Require an explicit nonempty authority for absolute and network-path references.
  if (!base || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)) {
    const authority = /^(?:https?:)?\/\/([^/?#]+)/i.exec(value)?.[1];
    if (!authority || authority.includes('@') || authority.endsWith(':')) return null;
  }
  try {
    const url = new URL(value, base);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') ||
        url.username || url.password || url.port || url.href.length > 4096) return null;
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}

/**
 * Inspect a proposed URL and recorded Location values without network access.
 * Both outcomes prohibit a request. Never treat URL syntax as proof of the peer.
 * protectedHosts must include all local service domains, including custom hosts,
 * as canonical lower-case ASCII DNS names.
 */
export function inspectOutboundChain(
  purpose: OutboundPurpose, initial: string, locations: readonly string[],
  protectedHosts: readonly string[],
): Inspection {
  if (!['ogp', 'health', 'webhook'].includes(purpose) ||
      !protectedHosts.length || !protectedHosts.every(dnsName)) {
    return { status: 'blocked', reason: 'configuration', hop: 0 };
  }
  const limit = purpose === 'webhook' ? 0 : 5;
  if (locations.length > limit) {
    return { status: 'blocked', reason: 'redirect-limit', hop: limit + 1 };
  }

  const blocked = [...specialHosts, ...protectedHosts];
  const visited = new Set<string>();
  let previous: URL | undefined;
  for (const [hop, value] of [initial, ...locations].entries()) {
    const url = parseHop(value, previous);
    if (!url) return { status: 'blocked', reason: 'invalid-url', hop };
    const host = url.hostname;
    if (!dnsName(host) || blocked.some(name => host === name || host.endsWith('.' + name))) {
      return { status: 'blocked', reason: 'blocked-host', hop };
    }
    if (previous?.protocol === 'https:' && url.protocol === 'http:') {
      return { status: 'blocked', reason: 'downgrade', hop };
    }
    if (visited.has(url.href)) return { status: 'blocked', reason: 'loop', hop };
    visited.add(url.href);
    previous = url;
  }
  return { status: 'connection-unverified' };
}
