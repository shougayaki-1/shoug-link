import { createRoot } from 'react-dom/client';
import { AdminApp } from './AdminApp.tsx';

const root = document.getElementById('root');
if (!root) throw new Error('Admin root is missing');

// No stub provider or API call in the shipped bundle. SL-006 supplies the
// authenticated create adapter after the server boundary is proven.
createRoot(root).render(<AdminApp />);
