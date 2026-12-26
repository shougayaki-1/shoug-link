import '@shoug-link/admin-contract/no-eval';
import { internalList } from './features/links/internal-list.ts';
import { internalCreate } from './features/links/quick-create/internal.ts';
import { createRoot } from 'react-dom/client';
import { AdminApp } from './AdminApp.tsx';

const root = document.getElementById('root');
if (!root) throw new Error('Admin root is missing');

const createLink = import.meta.env.VITE_WEB_API_ENABLED === 'true' ? internalCreate : undefined;
createRoot(root).render(<AdminApp createLink={createLink} listLinks={createLink ? internalList : undefined} />);
