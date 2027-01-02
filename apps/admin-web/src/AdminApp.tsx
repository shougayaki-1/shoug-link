import { lazy, Suspense, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Container from '@mui/material/Container';
import CssBaseline from '@mui/material/CssBaseline';
import { ThemeProvider } from '@mui/material/styles';
import { theme } from './ui/theme.ts';
import { Viewport } from './ui/Viewport.tsx';
import { Header } from './ui/Header.tsx';
import { LinkList, type CreationFolder } from './features/links/list/LinkList.tsx';
import { ManagementNavigation } from './features/links/list/Navigation.tsx';
import type { ListLinks } from './features/links/list/model.ts';
import { TextImport } from './features/links/TextImport.tsx';
import { QuickCreate } from './features/links/quick-create/QuickCreate.tsx';
import type { OpenCreated } from './features/links/quick-create/created-detail.ts';
import type { CreatedPublication } from './features/links/quick-create/useCreatedPublication.ts';
import type { CreateLink } from './features/links/quick-create/model.ts';
import { markCreateReview, needsCreateReview } from './features/links/quick-create/review.ts';
import styles from './ui/admin.css?inline';

const AnalyticsPage = import.meta.env.VITE_WEB_API_ENABLED === 'true' && import.meta.env.VITE_ANALYTICS_ENABLED === 'true'
  ? lazy(() => import('./features/analytics/AnalyticsPage.tsx')) : null;
const HealthPage = import.meta.env.VITE_WEB_API_ENABLED === 'true' && import.meta.env.VITE_HEALTH_ENABLED === 'true'
  ? lazy(() => import('./features/health/HealthPage.tsx')) : null;
const WebhooksPage = import.meta.env.VITE_WEB_API_ENABLED === 'true' && import.meta.env.VITE_WEBHOOKS_ENABLED === 'true'
  ? lazy(() => import('./features/webhooks/WebhooksPage.tsx')) : null;

const ApprovalPage = import.meta.env.VITE_WEB_API_ENABLED === 'true' && import.meta.env.VITE_MCP_APPROVALS_ENABLED === 'true'
  ? lazy(() => import('./features/approvals/ApprovalPage.tsx')) : null;

type Props = { listLinks?: ListLinks; createLink?: CreateLink; writeClipboard?: (text: string) => Promise<void> };

function Links({ createLink: issue, listLinks, writeClipboard }: Props) {
  // While a quick creation is unresolved, a list scan can still miss it.
  // The import editor remains available but cannot check or send yet.
  const [creating, setCreating] = useState(false);
  const [otherChanges, setOtherChanges] = useState(0);
  const [pageRefresh, setPageRefresh] = useState(0);
  const invalidateMatch = () => setOtherChanges(value => value + 1);
  const refreshCurrent = () => setPageRefresh(value => value + 1);
  const createLink: CreateLink | undefined = issue && (async input => {
    setCreating(true);
    let unknown = true;
    try {
      const outcome = await issue(input);
      unknown = outcome.kind === 'unknown';
      if (outcome.kind === 'created') invalidateMatch();
      return outcome;
    } finally {
      if (unknown) invalidateMatch();
      setCreating(false);
    }
  });
  const [review, setReview] = useState(needsCreateReview);
  const [generation, setGeneration] = useState(0);
  const [importing, setImporting] = useState<boolean>();
  const [importFolder, setImportFolder] = useState<CreationFolder>();
  const destination = useRef<HTMLInputElement>(null);
  const refresh = () => setGeneration(value => value + 1);
  const importLinks = createLink && !review ? (folder?: CreationFolder) => { setImportFolder(folder); setImporting(true); } : undefined;

  const create = (openCreated?: OpenCreated, canRead = false, publication?: CreatedPublication, folder?: CreationFolder) => review && createLink ? <Alert severity="warning">
    <strong>前回の作成結果を確認してください</strong>
    <div>短縮URLが発行済みの可能性があります。重複を防ぐため、一覧で登録状況を確認してください。</div>
    <Button onClick={() => {
      markCreateReview(false);
      markCreateReview(false, 'import');
      setReview(false);
    }}>一覧を確認しました</Button>
  </Alert> : <QuickCreate destination={destination} createLink={createLink} writeClipboard={writeClipboard}
    onCreated={refresh} onUnconfirmed={refreshCurrent} openCreated={openCreated} canRead={canRead} publication={publication} folder={folder} />;

  return <>
    {listLinks ? <LinkList generation={generation} listLinks={listLinks} writeClipboard={writeClipboard}
      destination={createLink && !review ? destination : undefined} create={create} importLinks={importLinks}
      pageRefresh={pageRefresh} onLinkChange={invalidateMatch} /> : <>
      <Header importLinks={importLinks && (()=>importLinks())} creation={!!createLink && !review} />
      <Container component="main" maxWidth="md" className="sl-standalone"><h1>リンクを短縮</h1>{create()}</Container>
    </>}
    {issue && !review && importing !== undefined && <TextImport open={importing} close={() => setImporting(false)}
      folder={importFolder} creating={creating} createLink={issue} listLinks={listLinks} generation={otherChanges} writeClipboard={writeClipboard} onChange={refreshCurrent} />}
  </>;
}

export function AdminApp(props: Props) {
  const path = location.pathname;
  const Page = path === '/analytics' || /^\/links\/[^/]+\/analytics$/.test(path) ? AnalyticsPage
    : path === '/health' || /^\/links\/[^/]+\/health$/.test(path) ? HealthPage
    : path === '/integrations/webhooks' ? WebhooksPage
    : /^\/approvals\/[a-f0-9-]{36}$/.test(path) ? ApprovalPage : null;

  return <ThemeProvider theme={theme} defaultMode="system" modeStorageKey="shoug-link-theme">
    <CssBaseline />
    <Viewport />
    <style>{styles}</style>
    {Page ? <>
      <Header management />
      <Container disableGutters className="sl-management sl-management-with-nav">
        <Suspense fallback={<p role="status">読み込み中…</p>}><Page /></Suspense>
      </Container>
      <ManagementNavigation analytics={path === '/analytics' || path.endsWith('/analytics')} />
    </> : <Links {...props} />}
  </ThemeProvider>;
}
