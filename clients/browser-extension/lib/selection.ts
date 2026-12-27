import { isDestination } from '@shoug-link/quick-links';

export type Draft = { url: string; source: 'page'|'link'|'invalid'|'manual' };

/** Context menu values are consumed once and never written to storage. */
export function selection() {
  let pending: {tabId:number; url:string; expires:number} | undefined;
  return {
    set(tabId: number, value: unknown) {
      const url = typeof value === 'string' ? value.trim() : '';
      pending = {tabId, url:isDestination(url) ? url : '', expires: Date.now()+60000};
    },
    take(tabId?: number, page?: string): Draft {
      const item = pending;
      pending = undefined;
      if (item && tabId === item.tabId && item.expires >= Date.now()) {
        return item.url ? {url:item.url, source:'link'} : {url:'', source:'invalid'};
      }
      return isDestination(page) ? {url:page,source:'page'} : {url:'',source:'manual'};
    },
  };
}
