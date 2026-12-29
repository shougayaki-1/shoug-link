import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import TextField from '@mui/material/TextField';
import { Icon } from '../../ui/Icon.tsx';
import { AliasManager } from './aliases/AliasManager.tsx';
import { PublicationStatus } from './list/PublicationStatus.tsx';
import { PublicationPreview } from './PublicationPreview.tsx';
import { LinkPassword } from './password/LinkPassword.tsx';
import { RuleManager } from './rules/RuleManager.tsx';
import { UsageLimits } from './usage/UsageLimits.tsx';
import { LinkHistory } from './history/LinkHistory.tsx';
import { linkName, type ListItem } from './list/model.ts';
import { type Command, useLinkMutation } from './useLinkMutation.ts';
import { confirmDiscardRetry } from './retry-window.ts';
import { useResultCopy } from './useResultCopy.ts';

type Tool = { kind: 'history' } | { kind: 'aliases' } | { kind: 'usage' } | { kind: 'rules' } | { kind: 'password' };
export type LinkAction = { item: ListItem; command: Command | Tool };

const labels = { delete: 'ごみ箱に移動', restore: '復元', duplicate: '複製', version: '過去の版に戻す' };

export function LinkCommand({ action, close, completed, writeClipboard }: {
  action: LinkAction;
  close: () => void;
  completed: (notice?: string, updated?: ListItem) => void;
  writeClipboard?: (text:string) => Promise<void>;
}) {
  const { item } = action;
  const [command, setCommand] = useState(action.command);
  const [copyUrl, setCopyUrl] = useState<string>();
  const { copy, copyState, output } = useResultCopy(writeClipboard);
  const { busy, failure, save } = useLinkMutation();

  // A background refresh may replace the page and close the detail pane.
  // These dialogs own the original item and draft until explicitly dismissed.
  if (command.kind === 'aliases') {
    return <AliasManager item={item} badge={<PublicationStatus item={item} />} reload={completed} close={close} />;
  }
  if (command.kind === 'usage') {
    return import.meta.env.VITE_STRICT_LIMITS_ENABLED === 'true' && <UsageLimits item={item} reload={completed} close={close} />;
  }
  if (command.kind === 'rules') {
    return import.meta.env.VITE_REDIRECT_RULES_ENABLED === 'true' &&
      <RuleManager item={item} close={changed => changed ? completed() : close()} />;
  }
  if (command.kind === 'password') {
    return import.meta.env.VITE_PASSWORD_PROTECTION_ENABLED === 'true' &&
      <LinkPassword item={item} reload={completed} close={close} />;
  }
  if (command.kind === 'history') {
    return <Dialog open onClose={close} fullWidth maxWidth="md" aria-label="変更履歴">
      <DialogContent><LinkHistory linkId={item.id} restore={item.status === 'deleted' ? undefined : {
        current: item.revision, shortUrl: item.shortUrl, onRestore: setCommand,
      }} /></DialogContent>
      <DialogActions><Button onClick={close}>閉じる</Button></DialogActions>
    </Dialog>;
  }

  function cancel() {
    if (busy) return;
    if (copyUrl || failure?.uncertain || failure?.stale) completed();
    else close();
  }

  const label = labels[command.kind];
  return <Dialog open onClose={() => {
    if (!busy && (!failure?.uncertain || confirmDiscardRetry())) cancel();
  }} fullWidth maxWidth="xs" aria-labelledby="command-title">
    <DialogTitle id="command-title">{label}</DialogTitle>
    <DialogContent className="sl-confirm">
      {copyUrl ? <>
        {copyState === 'failed' ? <>
          <TextField label="新しい短縮URL" value={copyUrl} fullWidth margin="dense" autoFocus
            inputRef={output} onFocus={event => event.target.select()} autoComplete="off"
            slotProps={{ input:{ readOnly:true }, htmlInput:{ dir:'ltr' } }} />
          <Alert severity="warning">コピーできませんでした。選択した短縮URLを手動でコピーしてください。</Alert>
        </> : <p role="status">新しい短縮URL　{copyUrl}</p>}
        {copyState === 'copied' && <p role="status">新しい短縮URLをコピーしました。</p>}
      </> : <>
        <strong>{linkName(item)}</strong>
        <div dir="ltr">{item.shortUrl}</div>
        {command.kind === 'duplicate' ? <>
          <p>転送先、名前、説明を複製し、同じドメインに新しい短縮URLを公開します。</p>
          <details className="sl-expand">
            <summary>複製する転送先を確認<Icon name="down" /></summary>
            <div dir="ltr"><bdi>{item.destinationUrl}</bdi></div>
          </details>
          <p>停止状態や公開期間、フォルダ、タグ、お気に入り、別名URL{import.meta.env.VITE_REDIRECT_RULES_ENABLED === 'true' && '、転送条件'}は引き継ぎません。停止中や公開期間外のリンクでも、複製するとすぐに公開されます。</p>
        </>
          : command.kind === 'version' ? <>
            <p>第{command.version}版の転送先</p>
            <div dir="ltr"><bdi>{command.settings.destinationUrl}</bdi></div>
            <PublicationPreview item={command.settings} changed={false} />
            <p>この転送先、名前、説明、お気に入り、公開期間、公開設定を新しい版として保存します。記録があればフォルダとタグも戻します。利用上限と使用済み回数は保持します。{import.meta.env.VITE_REDIRECT_RULES_ENABLED === 'true' && '転送条件の記録があれば、その条件も復元します。'}</p>
            {command.settings.status === 'active' && <p>公開設定に戻すと転送が再開する場合があります。</p>}
          </>
          : command.kind === 'delete' ? <p>転送を停止し、ごみ箱に移動します。短縮URLは引き続き予約されます。</p>
          : <p>削除前の設定に戻します。公開設定だった場合は転送が再開することがあります。</p>}
      </>}
      {failure && <Alert severity="warning">{failure.message}
        {failure.uncertain && <div>一覧を再取得すると、この操作の再試行情報は破棄されます。</div>}
      </Alert>}
    </DialogContent>
    <DialogActions>
      <Button disabled={busy} onClick={cancel}>{copyUrl ? '閉じる' : failure?.stale || failure?.uncertain ? '一覧を再取得' : 'キャンセル'}</Button>
      {copyUrl && <Button variant="contained" disabled={copyState === 'copying'}
        onClick={() => copy(copyUrl)}>新しいURLをコピー</Button>}
      {!copyUrl && !failure?.stale && <Button disabled={busy} variant="contained"
        color={command.kind === 'delete' ? 'error' : 'primary'} onClick={async () => {
          const result = await save(item, command);
          if (!result) return;
          if ('duplicate' in result) setCopyUrl(result.duplicate);
          else completed(command.kind === 'delete' ? 'ごみ箱に移動しました。' : '復元しました。', result.updated);
        }}>{failure?.uncertain ? '同じ操作を再試行' : label}</Button>}
    </DialogActions>
  </Dialog>;
}
