import { useState, type ReactNode } from 'react';
import { useColorScheme } from '@mui/material/styles';
import { Icon, IconButton } from './Icon.tsx';
import { Panel } from './Panel.tsx';
import { DailyHelp } from './DailyHelp.tsx';

export type ManagementProps = {
  importLinks?: () => void;
};

export function ManagementLinks({ importLinks }: ManagementProps) {
  if (import.meta.env.VITE_WEB_API_ENABLED !== 'true' && !importLinks) return null;
  return <>
    {import.meta.env.VITE_WEB_API_ENABLED === 'true' && <>
      {import.meta.env.VITE_ANALYTICS_ENABLED === 'true' &&
        <a href="/analytics"><Icon name="analytics" />アクセス分析</a>}
      {import.meta.env.VITE_HEALTH_ENABLED === 'true' &&
        <a href="/health"><Icon name="health" />リンクの状態</a>}
      {import.meta.env.VITE_WEBHOOKS_ENABLED === 'true' &&
        <a href="/integrations/webhooks"><Icon name="webhook" />Webhook</a>}
    </>}
    {importLinks && <button type="button" onClick={importLinks}><Icon name="upload" />インポート</button>}
  </>;
}

function Appearance() {
  const { mode, setMode } = useColorScheme();
  return <label className="sl-appearance">
    <Icon name="palette" />
    外観
    <select value={mode ?? 'system'} onChange={event => {
      const value = event.target.value;
      if (value === 'light' || value === 'dark' || value === 'system') setMode(value);
    }}>
      <option value="system">端末に合わせる</option>
      <option value="light">ライト</option>
      <option value="dark">ダーク</option>
    </select>
  </label>;
}

export function Header({ children, importLinks, management, inert, commands, creation, openTrash, exportLinks, exportDisabled }: ManagementProps & {
  children?: ReactNode; management?: boolean; inert?: boolean; creation?: boolean;
  commands?: () => void;
  openTrash?: () => void;
  exportLinks?: () => void;
  exportDisabled?: boolean;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [help,setHelp] = useState(false);
  const close = () => { setHelp(false); setAnchor(null); };
  return <header className={'sl-header' + (children ? ' with-search' : '')} inert={inert}>
    <div className="sl-brand"><Icon name="link" size={36} />Shoug Link</div>
    {children}
    <div className="sl-header-actions">
      {management && <a href="/" className="sl-back-link"><Icon name="back" size={20} />リンク管理</a>}
      {commands && <button type="button" className="sl-command-trigger" title="操作メニュー（⌘K / Ctrl+K）"
        aria-label="操作メニュー" aria-keyshortcuts="Meta+k Control+k" aria-haspopup="dialog" onClick={commands}>
        <Icon name="keyboard" size={20} />操作
      </button>}
      <IconButton icon="settings" label="設定" aria-haspopup="dialog" aria-expanded={!!anchor}
        onClick={event => setAnchor(event.currentTarget)} />
    </div>
    {anchor && <Panel title={help ? '使い方' : '設定'} close={close} anchor={anchor}>
      <div className="sl-commands">
        <button type="button" onClick={() => setHelp(value => !value)}>
          <Icon name={help ? 'back' : 'help'} />{help ? '設定に戻る' : '使い方'}
        </button>
      </div>
      {help ? <DailyHelp listing={!!commands} creation={!!creation} importing={!!importLinks} management={!!management} />
        : <>
          <Appearance />
          <div className="sl-commands">
            {commands && <button type="button" aria-haspopup="dialog" aria-keyshortcuts="Meta+k Control+k"
              onClick={() => { close(); commands(); }}><Icon name="keyboard" />操作メニュー・キー設定</button>}
            {openTrash && <button type="button" onClick={()=>{close();openTrash();}}><Icon name="trash"/>ごみ箱</button>}
            {exportLinks && <button type="button" disabled={exportDisabled} onClick={()=>{close();exportLinks();}}><Icon name="download"/>エクスポート</button>}
            <ManagementLinks importLinks={importLinks && (() => { close(); importLinks(); })} />
          </div>
        </>}
    </Panel>}
  </header>;
}
