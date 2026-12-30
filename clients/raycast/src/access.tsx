import { useEffect, useState, type ReactNode } from 'react';
import { Action, ActionPanel, Detail } from '@raycast/api';
import { failed, notConfigured } from '@shoug-link/quick-links';
import { run } from './client';

export type Execute = NonNullable<typeof run>;

export function Access({children}: {children:(execute:Execute)=>ReactNode}) {
  const [pending,setPending] = useState<'login'|'status'|null>(run ? 'status' : null);
  const [ready,setReady] = useState(false);
  const [message,setMessage] = useState('検証用アカウントに接続してください。');
  async function check(kind:'login'|'status') {
    if (!run) return;
    setPending(kind);
    try {
      const response = await run({kind});
      if (response.kind === 'status') {
        setReady(response.connected);
        if (!response.connected) setMessage('未接続です。「接続」から検証用アカウントに接続してください。');
      } else setMessage(response.kind === 'error' ? response.error : failed);
    } catch {
      setMessage(failed);
    } finally { setPending(null); }
  }
  useEffect(()=>{ void check('status'); },[]);
  if (!run) return <Detail markdown={notConfigured} />;
  if (ready) return children(run);
  const checking = pending==='status' ? '接続状態を確認しています。' : '接続結果を待っています。';
  return <Detail isLoading={!!pending} markdown={pending ? checking : message} actions={pending ? undefined :
    <ActionPanel><Action title="接続" onAction={()=>check('login')} /></ActionPanel>} />;
}
