import Alert from '@mui/material/Alert';
import { markCreateReview, needsCreateReview } from './features/links/quick-create/review.ts';
import { TextImport } from './features/links/TextImport.tsx';
import { lazy, Suspense, useState } from 'react';
import Button from '@mui/material/Button';
import { LinkList } from './features/links/list/LinkList.tsx';
import type { ListLinks } from './features/links/list/model.ts';
import Box from '@mui/material/Box';
import CssBaseline from '@mui/material/CssBaseline';
import Container from '@mui/material/Container';
import Typography from '@mui/material/Typography';
import { ThemeProvider, createTheme, useColorScheme } from '@mui/material/styles';
import { QuickCreate } from './features/links/quick-create/QuickCreate.tsx';
import type { CreateLink } from './features/links/quick-create/model.ts';

const AnalyticsPage = import.meta.env.VITE_WEB_API_ENABLED==='true' && import.meta.env.VITE_ANALYTICS_ENABLED==='true'
  ? lazy(()=>import('./features/analytics/AnalyticsPage.tsx')) : null;
const HealthPage = import.meta.env.VITE_WEB_API_ENABLED==='true' && import.meta.env.VITE_HEALTH_ENABLED==='true'
  ? lazy(()=>import('./features/health/HealthPage.tsx')) : null;

const WebhooksPage = import.meta.env.VITE_WEB_API_ENABLED==='true' && import.meta.env.VITE_WEBHOOKS_ENABLED==='true'
  ? lazy(()=>import('./features/webhooks/WebhooksPage.tsx')) : null;

// viewport-fit=cover exposes the device safe areas on Safari/PWA. Keep the
// content in ordinary document flow and reserve physical (not logical) edges,
// including when the phone rotates. A zero inset leaves desktop layout intact.
const safeAreaPadding = {
  paddingTop: 'var(--shoug-safe-area-top, 0px)',
  paddingRight: 'var(--shoug-safe-area-right, 0px)',
  paddingBottom: 'var(--shoug-safe-area-bottom, 0px)',
  paddingLeft: 'var(--shoug-safe-area-left, 0px)',
};

const theme = createTheme({
  cssVariables: { colorSchemeSelector: 'class' },
  colorSchemes: {
    light: { palette: {
      primary: { main: '#3859C8', contrastText: '#FFFFFF' },
      secondary: { main: '#575E79' },
      background: { default: '#F6F7FC', paper: '#FFFFFF' },
      text: { primary: '#1A1B24', secondary: '#55586B' },
    } },
    dark: { palette: {
      primary: { main: '#B8C6FF', contrastText: '#182962' },
      background: { default: '#12131A', paper: '#20212B' },
      text: { primary: '#E5E4ED', secondary: '#C7C7D5' },
    } },
  },
  typography: {
    fontFamily: '"Noto Sans JP", -apple-system, BlinkMacSystemFont, system-ui, sans-serif',
    h4: { fontWeight: 720, fontSize: 'clamp(1.75rem, 5vw, 2rem)', lineHeight: 1.3 },
  },
  components: {
    MuiCssBaseline: { styleOverrides: {
      ':root': {
        '--shoug-safe-area-top': 'env(safe-area-inset-top, 0px)',
        '--shoug-safe-area-right': 'env(safe-area-inset-right, 0px)',
        '--shoug-safe-area-bottom': 'env(safe-area-inset-bottom, 0px)',
        '--shoug-safe-area-left': 'env(safe-area-inset-left, 0px)',
      },
      body: safeAreaPadding,
    } },
    // Dialog portals are fixed to the viewport, outside the body's padded
    // content. Inset their container once, including mobile fullscreen dialogs.
    MuiDialog: { styleOverrides: { container: safeAreaPadding } },
    MuiButton: { styleOverrides: { root: { minHeight: 48, borderRadius: 24, paddingInline: 20,
      '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
      '&.Mui-focusVisible': { outline: '2px solid currentColor', outlineOffset: 3 },
    } } },
  },
});

function ThemePicker() {
  const { mode, setMode } = useColorScheme();
  return (
    <Box component="label" sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: '0.875rem' }}>
      外観
      <Box component="select" value={mode ?? 'system'} onChange={event => {
        const next = event.target.value;
        if (next === 'light' || next === 'dark' || next === 'system') setMode(next);
      }} sx={{
        minHeight: 48, px: 1.5, border: 1, borderColor: 'divider', borderRadius: 6,
        font: 'inherit', color: 'text.primary', bgcolor: 'background.paper',
        '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 },
      }}>
        <option value="system">端末に合わせる</option>
        <option value="light">ライト</option>
        <option value="dark">ダーク</option>
      </Box>
    </Box>
  );
}

type Props = { listLinks?: ListLinks; createLink?: CreateLink; writeClipboard?: (text: string) => Promise<void> };

export function AdminApp({ createLink, listLinks, writeClipboard }: Props) {
  const analytics=AnalyticsPage && (location.pathname==='/analytics' || /^\/links\/[^/]+\/analytics$/.test(location.pathname));
  const health=HealthPage && (location.pathname==='/health' || /^\/links\/[^/]+\/health$/.test(location.pathname));
  const hooks=WebhooksPage && location.pathname==='/integrations/webhooks';
  const [review, setReview] = useState(needsCreateReview);
  const [generation, setGeneration] = useState(0);
  const create: CreateLink | undefined = createLink && (async input => {
    const result = await createLink(input);
    if (result.kind === 'created') setGeneration(value => value + 1);
    return result;
  });

  return (
    <ThemeProvider theme={theme} defaultMode="system" modeStorageKey="shoug-link-theme">
      <CssBaseline />
      <Box component="header" sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Container sx={{ py: 1, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
          <Typography sx={{ fontWeight: 750 }}>Shoug Link</Typography>
          {AnalyticsPage && <Button href={analytics?'/':'/analytics'}>{analytics?'リンク管理':'アクセス分析'}</Button>}
          {HealthPage && <Button href={health?'/':'/health'}>{health?'リンク管理':'リンクの状態'}</Button>}
          {WebhooksPage && <Button href={hooks?'/':'/integrations/webhooks'}>{hooks?'リンク管理':'Webhook'}</Button>}
          <ThemePicker />
        </Container>
      </Box>
      {analytics && AnalyticsPage ? <Suspense fallback={<Typography role="status">分析を開いています。</Typography>}>
        <AnalyticsPage />
      </Suspense> : health && HealthPage ? <Suspense fallback={<Typography role="status">確認結果を開いています。</Typography>}>
        <HealthPage />
      </Suspense> : hooks && WebhooksPage ? <Suspense fallback={<Typography role="status">配信設定を開いています。</Typography>}>
        <WebhooksPage />
      </Suspense> : <Container component="main" maxWidth={listLinks ? 'lg' : 'sm'} sx={{ py: { xs: 3, sm: 7 },
        display: 'grid', gap: 3, alignItems: 'start',
        gridTemplateColumns: listLinks ? { xs: 'minmax(0, 1fr)', md: 'minmax(0, 2fr) minmax(0, 3fr)' } : 'minmax(0, 1fr)',
      }}>
        <Box sx={{minWidth:0}}>
          {review && createLink ? <Alert severity="warning">
            <Typography component="h1" variant="h6">前回の作成結果を確認してください</Typography>
            短縮URLがすでに発行されている場合があります。重複を防ぐため、リンク一覧で登録状況を確認してから新しく作成してください。
            <Button fullWidth variant="outlined" sx={{ mt: 2 }} onClick={() => {
              markCreateReview(false);
              markCreateReview(false, 'import');
              setReview(false);
            }}>一覧を確認しました</Button>
          </Alert> : <>
            <QuickCreate createLink={create} writeClipboard={writeClipboard} />
            {createLink && <TextImport createLink={createLink} onChange={()=>setGeneration(value=>value+1)} />}
          </>}
        </Box>
        {listLinks && <LinkList generation={generation} listLinks={listLinks} writeClipboard={writeClipboard} />}
      </Container>}
    </ThemeProvider>
  );
}
