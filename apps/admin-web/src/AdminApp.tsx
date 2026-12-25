import Box from '@mui/material/Box';
import CssBaseline from '@mui/material/CssBaseline';
import Container from '@mui/material/Container';
import Typography from '@mui/material/Typography';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import { QuickCreate } from './features/links/quick-create/QuickCreate.tsx';
import type { CreateLink } from './features/links/quick-create/model.ts';

const theme = createTheme({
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
    MuiButton: { styleOverrides: { root: { minHeight: 48, borderRadius: 24, paddingInline: 20,
      '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
      '&.Mui-focusVisible': { outline: '2px solid currentColor', outlineOffset: 3 },
    } } },
  },
});

type Props = { createLink?: CreateLink; writeClipboard?: (text: string) => Promise<void> };

export function AdminApp(props: Props) {
  return (
    <ThemeProvider theme={theme} defaultMode="system" storageManager={null}>
      <CssBaseline />
      <Box component="header" sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Container sx={{ py: 2 }}>
          <Typography sx={{ fontWeight: 750 }}>Shoug Link</Typography>
        </Container>
      </Box>
      <Container component="main" maxWidth="sm" sx={{ py: { xs: 3, sm: 7 } }}>
        <QuickCreate {...props} />
      </Container>
    </ThemeProvider>
  );
}
