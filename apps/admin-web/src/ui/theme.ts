import { createTheme } from '@mui/material/styles';

// Portal dialogs do not inherit the body's content box. Inset each viewport
// exactly once, including landscape and standalone launches on iOS.
const safeAreaPadding = {
  paddingTop: 'var(--shoug-safe-area-top, 0px)',
  paddingRight: 'var(--shoug-safe-area-right, 0px)',
  paddingBottom: 'var(--shoug-safe-area-bottom, 0px)',
  paddingLeft: 'var(--shoug-safe-area-left, 0px)',
};

export const theme = createTheme({
  cssVariables: { colorSchemeSelector: 'class' },
  colorSchemes: {
    light: { palette: {
      primary: { main: '#0B57D0', contrastText: '#FFFFFF' },
      secondary: { main: '#525F71' },
      error: { main: '#B3261E' },
      background: { default: '#F8FAFD', paper: '#FFFFFF' },
      text: { primary: '#1F1F1F', secondary: '#444746' },
      divider: '#DADCE0',
    } },
    dark: { palette: {
      primary: { main: '#A8C7FA', contrastText: '#062E6F' },
      secondary: { main: '#C2C7CF' },
      error: { main: '#FFB4AB' },
      background: { default: '#131517', paper: '#1E2023' },
      text: { primary: '#E3E5E8', secondary: '#C3C7CE' },
      divider: '#43474E',
    } },
  },
  typography: {
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Yu Gothic UI", system-ui, sans-serif',
    h4: { fontWeight: 600, fontSize: 'clamp(1.375rem, 4vw, 1.5rem)', lineHeight: 1.35 },
    button: { textTransform: 'none', fontWeight: 550 },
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
    MuiDialog: { styleOverrides: {
      container: safeAreaPadding,
      paper: {
        borderRadius: 22, backgroundImage: 'none',
        '@media (max-width: 599px)': {
          '&:not(.MuiDialog-paperFullScreen)': { margin: 12, width: 'calc(100% - 24px)', maxHeight: 'calc(100% - 24px)' },
        },
      },
      paperFullScreen: { borderRadius: 0 },
    } },
    MuiDialogTitle: { styleOverrides: { root: { fontWeight: 550 } } },
    MuiDialogActions: { styleOverrides: { root: { flexWrap: 'wrap', padding: 12 } } },
    MuiButton: { defaultProps: { disableElevation: true }, styleOverrides: {
      root: {
        minHeight: 48, borderRadius: 24, paddingInline: 18,
        '&.Mui-focusVisible': { outline: '2px solid var(--mui-palette-primary-main)', outlineOffset: 2 },
      },
      outlined: { borderColor: 'var(--sl-outline)' },
    } },
    MuiOutlinedInput: { styleOverrides: { root: { borderRadius: 10 } } },
    MuiAlert: { styleOverrides: { root: { borderRadius: 12, overflowWrap: 'anywhere' } } },
  },
});
