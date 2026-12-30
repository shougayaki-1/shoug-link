import type {LinkAlias, PublicDomain} from '@shoug-link/admin-contract/links';

export type AliasFilter = 'all' | 'enabled' | 'paused' | 'domain-unavailable';

// This is a presentation-only view of the already fetched alias snapshot.
export function domainAvailable(alias:LinkAlias, domains:readonly PublicDomain[]) {
  return domains.some(d=>d.id===alias.domainId && alias.shortUrl==='https://'+d.hostname+'/'+alias.slug);
}

export function matchingAliases(aliases:readonly LinkAlias[], domains:readonly PublicDomain[],
  query:string, filter:AliasFilter) {
  const term=query.trim().toLowerCase();
  return aliases.filter(alias=>{
    if (term && !alias.shortUrl.toLowerCase().includes(term)) return false;
    if (filter==='enabled') return alias.enabled;
    if (filter==='paused') return !alias.enabled;
    if (filter==='domain-unavailable') return !domainAvailable(alias,domains);
    return true;
  });
}
