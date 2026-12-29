import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { browserCode, failed, quickLinks, type Action, type Profile } from '@shoug-link/quick-links';
import { selection } from '../lib/selection';

declare const __PUBLIC_METADATA__: Profile | null;

export default defineBackground(() => {
  const configured = __PUBLIC_METADATA__;
  const metadata = configured && browser.identity.getRedirectURL('oauth') === configured.redirectUri ? configured : null;
  const storeKey = 'session';
  const auth = quickLinks(metadata, {
    async load() { return (await browser.storage.session.get(storeKey))[storeKey]; },
    async save(value) { await browser.storage.session.set({[storeKey]:value}); },
    async clear() { await browser.storage.session.remove(storeKey); },
  }, () => browserCode(metadata!, browser.identity.getRedirectURL('oauth'), url =>
    browser.identity.launchWebAuthFlow({url,interactive:true})));

  const draft = selection();
  browser.runtime.onInstalled.addListener(() => {
    browser.contextMenus.create({id:'shorten',title:'shoug-link で短縮する',contexts:['link','selection']});
  });
  browser.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== 'shorten' || tab?.id === undefined) return;
    draft.set(tab.id, info.pageUrl ?? tab.url, info.linkUrl ?? info.selectionText);
    // If the browser declines to open the popup, the action remains available manually.
    void browser.action.openPopup({windowId:tab.windowId}).catch(() => {});
  });

  async function handle(input: Action | {kind:'draft'}) {
    if (input?.kind !== 'draft') return auth(input);
    const [tab] = await browser.tabs.query({currentWindow:true,active:true});
    return {kind:'draft', ...draft.take(tab?.id, tab?.url), configured:!!metadata};
  }

  browser.runtime.onMessage.addListener((input, sender, reply) => {
    if (sender.id !== browser.runtime.id || sender.url !== 'chrome-extension://' + browser.runtime.id + '/popup.html')
      return false;
    void handle(input).then(reply, () => reply({kind:'error',error:failed}));
    return true;
  });
});
