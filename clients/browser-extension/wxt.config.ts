import { defineConfig } from 'wxt';
import { origin, profile } from '@shoug-link/quick-links/profile';

const metadata = profile('browser', process.env.SHOUG_LINK_BROWSER_PUBLIC_METADATA);
export default defineConfig({
  imports: false,
  manifest: {
    name: 'shoug-link',
    description: '現在のページや選択したリンクを確認して短縮し、保存済みリンクを検索します。',
    minimum_chrome_version: '127',
    permissions: metadata ? ['activeTab','contextMenus','storage','identity'] : ['activeTab','contextMenus'],
    host_permissions: metadata ? [origin + '/*',metadata.issuer + '/*'] : [],
    icons: { 192: 'link-192.png' },
  },
  vite: () => ({ define: { __PUBLIC_METADATA__: JSON.stringify(metadata) } }),
});
