import { createRoot } from 'react-dom/client';
import CssBaseline from '@mui/material/CssBaseline';
import Container from '@mui/material/Container';
import { LinkHistory } from '../../src/features/links/history/LinkHistory.tsx';

createRoot(document.getElementById('root')!).render(<>
  <CssBaseline />
  <Container maxWidth="md">
    <LinkHistory linkId="00000000-0000-7000-8000-000000000001" />
  </Container>
</>);
