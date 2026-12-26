import { useEffect, useState, type ReactNode } from 'react';
import { Action, ActionPanel, Detail } from '@raycast/api';
import { failed, notConfigured, type Action as Request, type Reply } from '@shoug-link/quick-links';
import { run } from './client';

export type Execute = (action:Request) => Promise<Reply>;

export function Access({children}: {children:(execute:Execute)=>ReactNode}) {
  const [busy,setBusy] = useState(!!run);
  const [ready,setReady] = useState(false);
  const [message,setMessage] = useState('検証用アカウントに接続してください。');
  async function check(kind:'login'|'status') {
    if (!run) return;
    setBusy(true);
    const response = await run({kind});
    if (response.kind === 'status') setReady(response.connected);
    else setMessage(response.kind === 'error' ? response.error : failed);
    setBusy(false);
  }
  useEffect(()=>{ void check('status'); },[]);
  if (!run) return <Detail markdown={notConfigured} />;
  if (ready) return children(run);
  return <Detail isLoading={busy} markdown={message} actions={busy ? undefined :
    <ActionPanel><Action title="接続" onAction={()=>check('login')} /></ActionPanel>} />;
}
