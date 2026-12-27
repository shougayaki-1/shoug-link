import { ClassificationEditor, type ClassificationPatch } from './ClassificationEditor.tsx';
import { ConflictPreview, LinkHistory } from './history/LinkHistory.tsx';
import { useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { link, detailedLink, type UpdateLink } from '@shoug-link/admin-contract/links';
import { rulesRestricted, webMutation } from './quick-create/internal.ts';
import { parseDestination, parseShortUrl } from './quick-create/model.ts';
import type { ListItem } from './list/model.ts';

type Action = 'edit'|'delete'|'restore'|'duplicate'|'version';
const labels = {edit:'編集',delete:'ゴミ箱に移動',restore:'復元',duplicate:'複製',version:'過去の版に戻す'};

const periodFields = [['startsAt','開始日時'],['expiresAt','終了日時']] as const;
function japanTime(value?:string|null) {
  return value ? new Date(Date.parse(value)+9*3600000).toISOString().slice(0,-1) : '';
}

export function LinkEditor({item,reload}:{item:ListItem;reload:()=>void}) {
  const [classification,setClassification] = useState<ClassificationPatch>({});
  const [version,setVersion] = useState<number>();
  const [copyUrl,setCopyUrl] = useState<string>();
  const [history,setHistory] = useState(false);
  const [action,setAction] = useState<Action|null>(null);
  const [message,setMessage] = useState('');
  const [busy,setBusy] = useState(false);
  const [stale,setStale] = useState(false);
  const [conflict, setConflict] = useState(false);
  const pending = useRef<{key:string;intent:string}|null>(null);
  const sending = useRef(false);

  async function save(op:Action, body?:UpdateLink) {
    if (sending.current || stale) return;
    const intent = JSON.stringify([item.etag,op,body,version]);
    if (pending.current && pending.current.intent !== intent) {
      setMessage('直前の変更結果が不明です。一覧を再取得して確認してください。');
      setStale(true);
      return;
    }
    sending.current = true;
    setBusy(true);
    try {
      pending.current ??= {key:crypto.randomUUID(),intent};
      const path = '/internal/api/links/'+item.id+(op==='version'?'/versions/'+version+'/restore':op==='duplicate'?'/duplicate':op==='restore'?'/restore':'');
      const {sent,response} = await webMutation(path,op==='edit'?'PATCH':op==='delete'?'DELETE':'POST',
        pending.current.key,body,item.etag);
      if (!sent || [401,403].includes(response.status)) {
        setMessage('ログイン状態と操作権限を確認し、一覧を再取得してください。');
        setStale(true);
        return;
      }
      if (response.status === 412 && op === 'edit') {
        setConflict(true);
        setStale(true);
        setMessage('別の変更があるため保存できません。入力内容と保存済みの値を確認してください。一覧を再取得すると入力内容は破棄されます。');
        return;
      }
      if (op === 'version' && await rulesRestricted(response)) {
        pending.current = null;
        setMessage('利用上限またはパスワード保護があるため、転送条件を含む履歴は復元できません。現在の設定は変わっていません。');
        return;
      }
      if (op === 'duplicate' && response.status === 409) {
        const { code } = await response.json();
        if (code === 'usage_limit_restricted' || code === 'password_restricted') {
          pending.current = null;
          setMessage(code === 'password_restricted'
            ? 'パスワード保護中のリンクは複製できません。新しいリンクを作成してください。'
            : '利用上限があるリンクは複製できません。新しいリンクを作成してください。');
          return;
        }
      }
      if ([404,409,412].includes(response.status)) {
        setMessage('別の変更があるため保存できません。一覧を再取得して最新の内容を確認してください。');
        setStale(true);
        return;
      }
      if (response.status===422) {
        pending.current = null;
        setMessage('指定した設定を適用できません。転送先、ドメイン、分類を確認してください。');
        return;
      }
      if (op==='duplicate') {
        if (response.status!==201) throw Error();
        const result=link.parse(await response.json());
        if (result.id===item.id || result.revision!==1 || result.status!=='active' ||
            !parseShortUrl(result.shortUrl) || result.shortUrl===item.shortUrl || result.destinationUrl!==item.destinationUrl) throw Error();
        pending.current=null;
        setCopyUrl(result.shortUrl);
        return;
      }
      if (response.status!==200) throw Error();
      const result = detailedLink.parse(await response.json());
      if (result.id!==item.id || result.revision!==item.revision+1) throw Error();
      pending.current = null;
      setAction(null);
      setClassification({});
      reload();
    } catch {
      setMessage('変更結果を確認できません。同じ内容で再試行するか、一覧を再取得してください。');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function close() {
    if (busy) return;
    setAction(null);
    setMessage('');
    setVersion(undefined);
    setClassification({});
    setCopyUrl(undefined);
    if (pending.current || stale || copyUrl) reload();
  }

  return <>
    {item.status==='deleted'
      ? <Button onClick={()=>setAction('restore')}>復元</Button>
      : <><Button onClick={()=>setAction('edit')}>編集</Button>
        <Button onClick={()=>setAction('duplicate')}>複製</Button>
        <Button color="error" onClick={()=>setAction('delete')}>ゴミ箱に移動</Button></>}
    <Button onClick={()=>setHistory(true)}>履歴</Button>
    <Dialog open={history} onClose={()=>setHistory(false)} fullWidth maxWidth="md" aria-label="変更履歴">
      <DialogContent>{history && <LinkHistory linkId={item.id} restore={item.status==='deleted'?undefined:{
        current:item.revision,onRestore:target=>{setVersion(target);setHistory(false);setAction('version');}
      }} />}</DialogContent>
      <DialogActions><Button onClick={()=>setHistory(false)}>閉じる</Button></DialogActions>
    </Dialog>
    <Dialog open={action!==null} onClose={close} fullWidth maxWidth="sm" aria-labelledby="edit-title">
      <DialogTitle id="edit-title">{action && labels[action]}</DialogTitle>
      <form onSubmit={event=>{
        event.preventDefault();
        if (!action) return;
        if (action!=='edit') return void save(action);
        const fields = new FormData(event.currentTarget);
        const destinationUrl = parseDestination(String(fields.get('destinationUrl')));
        if (!destinationUrl) return setMessage('有効なHTTPまたはHTTPSのURLを入力してください。');
        const title = String(fields.get('title'));
        const description = String(fields.get('description'));
        const status = fields.get('status')==='active'?'active':'paused';
        const changes:UpdateLink = {...classification};
        if (destinationUrl!==item.destinationUrl) changes.destinationUrl=destinationUrl;
        // HTML text fields normalize line breaks. Do not write those display
        // conversions back to the API when only another setting changed.
        if (title!==item.title.replace(/[\r\n]/g,'')) changes.title=title.trim();
        if (description!==(item.description ?? '').replace(/\r\n?/g,'\n')) changes.description=description || null;
        if (status!==item.status) changes.status=status;
        for (const [key] of periodFields) {
          const raw=String(fields.get(key));
          const instant=raw?new Date(raw+'+09:00'):null;
          if (instant && !Number.isFinite(instant.getTime())) return setMessage('日時を確認してください。');
          const value=instant?.toISOString()??null;
          if (value!==(item[key]??null)) changes[key]=value;
        }
        const start=changes.startsAt===undefined?item.startsAt:changes.startsAt;
        const end=changes.expiresAt===undefined?item.expiresAt:changes.expiresAt;
        if (start && end && start>=end) return setMessage('終了日時は開始日時より後にしてください。');
        const isFavorite = fields.has('isFavorite');
        if (isFavorite !== Boolean(item.isFavorite)) changes.isFavorite = isFavorite;
        if (!Object.keys(changes).length) return setMessage('変更はありません。');
        void save('edit',changes);
      }}>
        <DialogContent dividers>
          <Stack spacing={2}>
            <Typography sx={{overflowWrap:'anywhere'}}>{item.shortUrl}</Typography>
            {conflict && <Typography component="h3" variant="subtitle1">入力内容</Typography>}
            {copyUrl ? <Typography role="status" sx={{overflowWrap:'anywhere'}}>新しい短縮URL　{copyUrl}</Typography>
              : action==='duplicate' ? <Typography>転送先、タイトル、説明を複製し、新しい短縮URLを公開します。停止中のリンクからも公開中のリンクが作成されます。</Typography>
              : action==='version' ? <Typography>第{version}版の転送先、タイトル、説明、お気に入り、公開期間、公開状態を新しい版として保存します。分類の記録がある版ではフォルダとタグも戻します。利用上限と使用済み回数は保持します。{import.meta.env.VITE_REDIRECT_RULES_ENABLED==='true' && '選択した版に条件別転送の記録があれば、その条件も復元します。'}公開中の版を選ぶと転送が再開します。</Typography>
              : action==='edit' ? <>
              <TextField name="title" label="タイトル" defaultValue={item.title} disabled={busy} slotProps={{ htmlInput: { readOnly: conflict } }} />
              <TextField name="destinationUrl" label="転送先URL" required defaultValue={item.destinationUrl} disabled={busy} slotProps={{ htmlInput: { readOnly: conflict } }} />
              <TextField name="description" label="説明" multiline defaultValue={item.description ?? ''} disabled={busy} slotProps={{ htmlInput: { readOnly: conflict } }} />
              <ClassificationEditor item={item} value={classification} onChange={setClassification}
                disabled={busy || stale || Boolean(pending.current)} />
              <Typography variant="body2">公開期間（日本時間）・空欄は制限なし</Typography>
              {periodFields.map(([key,label])=> <TextField key={key} name={key} type="datetime-local" label={label}
                defaultValue={japanTime(item[key])} disabled={busy}
                slotProps={{inputLabel:{shrink:true},htmlInput:{step:0.001,readOnly:conflict}}} />)}
              <FormControlLabel label="お気に入り" sx={{ minHeight: 48 }}
                control={<Checkbox name="isFavorite" defaultChecked={item.isFavorite ?? false} disabled={busy || conflict} />} />
              <label>公開状態　<select name="status" defaultValue={item.status} disabled={busy || conflict} style={{minHeight:48,font:'inherit'}}>
                <option value="active">公開中</option><option value="paused">停止中</option>
              </select></label>
            </> : <Typography>{action==='delete'?'転送を停止し、ゴミ箱に移動します。短縮URLは引き続き予約されます。':
              '削除前の状態に戻します。公開中だった場合は転送も再開します。'}</Typography>}
            {message && <Alert severity="warning">{message}</Alert>}
            {conflict && <ConflictPreview linkId={item.id} revision={item.revision} />}
          </Stack>
        </DialogContent>
        <DialogActions sx={{flexWrap:'wrap'}}>
          <Button disabled={busy} onClick={close}>{copyUrl?'閉じる':stale||pending.current?'一覧を再取得':'キャンセル'}</Button>
          {!copyUrl && !stale && action && <Button disabled={busy} type="submit" variant="contained"
            color={action==='delete'?'error':'primary'}>{action==='edit'?'保存':labels[action]}</Button>}
        </DialogActions>
      </form>
    </Dialog>
  </>;
}
