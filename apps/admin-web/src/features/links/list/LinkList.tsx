import { LinkQrDialog } from '../qr/ShortUrlQr.tsx';
import { LinkPassword } from '../password/LinkPassword.tsx';
import { UsageLimits } from '../usage/UsageLimits.tsx';
import { RuleManager } from '../rules/RuleManager.tsx';
import { ClassificationFilters } from './ClassificationFilters.tsx';
import { AliasManager } from '../aliases/AliasManager.tsx';
import { LinkEditor } from '../LinkEditor.tsx';
import { BulkActions } from './BulkActions.tsx';
import { PageExport } from './PageExport.tsx';
import { useEffect, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import Chip from '@mui/material/Chip';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { fromLocation, isStatus, listError, saveFilters, sortFilter, validSearch,
  type ListItem, type ListLinks, type ListPage, type ListQuery } from './model.ts';

type Clipboard = (text: string) => Promise<void>;
const labels = { active: '公開中', paused: '停止中', deleted: '削除済み' };
const orders = { newest: '新しい順', oldest: '古い順', updated: '更新が新しい順' };

function PublicationStatus({item}:{item:ListItem}) {
  const [now, setNow] = useState(Date.now);
  const start = item.startsAt ? Date.parse(item.startsAt) : -Infinity;
  const end = item.expiresAt ? Date.parse(item.expiresAt) : Infinity;
  useEffect(() => {
    if (item.status !== 'active') return;
    const boundary = now < start ? start : end;
    if (!Number.isFinite(boundary) || boundary <= now) return;
    // Browser timers cannot represent delays longer than a signed 32-bit integer.
    const timer = window.setTimeout(() => setNow(Date.now()),
      Math.min(2_147_483_647, Math.max(1, boundary - Date.now())));
    return () => window.clearTimeout(timer);
  }, [item.status, now, start, end]);
  const label = item.status !== 'active' ? labels[item.status]
    : now < start ? '公開予定' : now >= end ? '期間終了' : labels.active;
  return <Chip size="small" label={label} color={label === labels.active ? 'primary' : 'default'} />;
}

function LinkRow({ item, writeClipboard, reload, selected, toggle }: { selected:boolean; toggle:()=>void; reload:()=>void; item: ListItem; writeClipboard?: Clipboard }) {
  const [message, setMessage] = useState('');
  const url = useRef<HTMLSpanElement>(null);

  async function copy() {
    try {
      if (writeClipboard) await writeClipboard(item.shortUrl);
      else await navigator.clipboard.writeText(item.shortUrl);
      setMessage('コピーしました。');
    } catch {
      if (url.current) window.getSelection()?.selectAllChildren(url.current);
      setMessage('短縮URLを選択してコピーしてください。');
    }
  }

  return (
    <Box component="li" sx={{ py: 2, display: 'grid', alignItems: 'center', gap: 1.5,
      gridTemplateColumns: 'minmax(0, 1fr)',
      '& + li': { borderTop: 1, borderColor: 'divider' } }}>
      <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
          <Checkbox checked={selected} onChange={toggle} sx={{width:48,height:48}}
            slotProps={{input:{'aria-label':item.shortUrl+' を選択'}}} />
          <PublicationStatus item={item} />
          <Typography component="h3" sx={{ fontSize: '1rem', fontWeight: 650 }}>
            {item.isFavorite && <span role="img" aria-label="お気に入り">★ </span>}
            {item.title || '無題'}
          </Typography>
        </Stack>
        <Typography component="span" ref={url} dir="ltr"
          sx={{ display: 'block', my: 0.5, fontFamily: 'monospace', userSelect: 'all' }}>
          {item.shortUrl}
        </Typography>
        <Typography variant="body2" color="text.secondary" noWrap>
          転送先　{item.destinationUrl.split(/[?#]/, 1)[0]}
        </Typography>
      </Box>
      <Box sx={{display:'flex',alignItems:'center',flexWrap:'wrap',gap:0.5}}>
        <Button variant="outlined"  onClick={copy} aria-label={item.shortUrl + ' をコピー'}>コピー</Button>
        {item.status !== 'deleted' && <LinkQrDialog shortUrl={item.shortUrl} />}
        {import.meta.env.VITE_WEB_API_ENABLED === 'true' && <LinkEditor item={item} reload={reload} />}
        {import.meta.env.VITE_WEB_API_ENABLED === 'true' && item.status!=='deleted' &&
          <AliasManager item={item} badge={<PublicationStatus item={item} />} reload={reload} />}
        {import.meta.env.VITE_WEB_API_ENABLED === 'true' && import.meta.env.VITE_STRICT_LIMITS_ENABLED === 'true' &&
          item.status !== 'deleted' && <UsageLimits item={item} reload={reload} />}
        {import.meta.env.VITE_WEB_API_ENABLED==='true' && import.meta.env.VITE_REDIRECT_RULES_ENABLED==='true'
          && item.status!=='deleted' && <RuleManager item={item} reload={reload} />}
        {import.meta.env.VITE_WEB_API_ENABLED === 'true' && import.meta.env.VITE_PASSWORD_PROTECTION_ENABLED === 'true' &&
          item.status !== 'deleted' && <LinkPassword item={item} reload={reload} />}
        <Typography role="status" variant="body2">{message}</Typography>
      </Box>
    </Box>
  );
}

function PageRows({items,writeClipboard,reload}:{items:ListItem[];writeClipboard?:Clipboard;reload:()=>void}) {
  const [selected,setSelected]=useState<string[]>([]);
  const chosen=items.filter(item=>selected.includes(item.id));
  if (!items.length) return null;
  return <>
    <FormControlLabel label="このページをすべて選択" sx={{m:0,minHeight:48}}
      control={<Checkbox checked={chosen.length===items.length}
        indeterminate={chosen.length>0 && chosen.length<items.length}
        onChange={event=>setSelected(event.target.checked?items.map(item=>item.id):[])} />} />
    {chosen.length>0 && <Button onClick={()=>setSelected([])}>選択解除</Button>}
    {import.meta.env.VITE_WEB_API_ENABLED==='true' && <BulkActions items={chosen} reload={reload} />}
    <PageExport key={selected.join(',')} items={chosen.length?chosen:items} selected={chosen.length>0} />
    <Box component="ul" sx={{listStyle:'none',m:0,p:0}}>
      {items.map(item=><LinkRow key={item.id} item={item} writeClipboard={writeClipboard} reload={reload}
        selected={selected.includes(item.id)} toggle={()=>setSelected(previous=>previous.includes(item.id)
          ?previous.filter(id=>id!==item.id):[...previous,item.id])} />)}
    </Box>
  </>;
}

type Props = { generation: number; listLinks: ListLinks; writeClipboard?: Clipboard };

export function LinkList({ generation, listLinks, writeClipboard }: Props) {
  const [filters, setFilters] = useState<ListQuery>(fromLocation);
  const [draft, setDraft] = useState(filters);
  const [pagination, setPagination] = useState({ generation, cursors: [] as string[] });
  const { cursors } = pagination;
  function setCursors(next: string[]) {
    setPagination({ generation, cursors: next });
  }
  // After creating a link, refresh page one without clearing any search draft.
  if (generation !== pagination.generation) setCursors([]);
  const [snapshot, setSnapshot] = useState<{
    filters: ListQuery; cursors: string[]; generation: number; listLinks: ListLinks; result: ListPage;
  } | null>(null);
  // Never offer a stale page for export (or display) between a filter,
  // continuation, refresh or provider change and its next successful read.
  const page = snapshot && snapshot.filters === filters && snapshot.cursors === cursors &&
    snapshot.generation === generation && snapshot.listLinks === listLinks ? snapshot.result : null;
  const [failure, setFailure] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const invalid = !validSearch(draft.q ?? '');

  function reset(next: ListQuery) {
    setDraft(next);
    setFilters(next);
    setCursors([]);
  }

  useEffect(() => {
    const restore = () => reset(fromLocation());
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);

  useEffect(() => {
    let current = true;
    setSnapshot(null);
    setFailure('');
    const cursor = cursors.at(-1);
    listLinks({ ...filters, ...(cursor && { cursor }) }).then(
      result => { if (current) setSnapshot({ filters, cursors, generation, listLinks, result }); },
      error => { if (current) setFailure(listError(error)); },
    );
    return () => { current = false; };
  }, [listLinks, filters, cursors, generation]);

  function changePage(next: string[]) {
    setCursors(next);
    heading.current?.focus();
    heading.current?.scrollIntoView({ block: 'start' });
  }

  return (
    <Paper component="section" aria-labelledby="link-list" elevation={0}
      sx={{ p: { xs: 2.5, sm: 4 }, border: 1, borderColor: 'divider', borderRadius: 5 }}>
      <Typography id="link-list" variant="h5" component="h2" tabIndex={-1} ref={heading}
        sx={{ mb: 2, fontWeight: 700 }}>リンク一覧</Typography>
      <Box component="form" aria-label="リンクの検索" onSubmit={event => {
        event.preventDefault();
        if (invalid) return;
        const q = draft.q?.trim();
        const next = {
          ...(q && { q }),
          ...(draft.folderId && {folderId:draft.folderId}),
          ...(draft.tagIds && {tagIds:draft.tagIds}),
          ...(draft.status && { status: draft.status }),
          ...(draft.sort && { sort: draft.sort }),
          ...(draft.favorite && { favorite: draft.favorite }),
        };
        saveFilters(next);
        reset(next);
      }} sx={{ display: 'grid', gap: 1.5, alignItems: 'start',
        gridTemplateColumns: { xs: '1fr auto', sm: '1fr auto auto' } }}>
        <TextField type="search" label="リンクを検索" autoComplete="off" value={draft.q ?? ''}
          helperText={invalid ? '制御文字を除き256文字以内で入力してください。' : 'タイトル・短縮名・転送先・説明・タグ名'}
          error={invalid} sx={{ gridColumn: { xs: '1 / -1', sm: 'auto' }, minWidth: 0 }}
          onChange={event => setDraft({ ...draft, q: event.target.value })} />
        <Box component="select" aria-label="状態" value={draft.status ?? ''}
          onChange={event => {
            const value = event.target.value;
            setDraft({ ...draft, status: isStatus(value) ? value : undefined });
          }}
          sx={{ height: 56, px: 1, minWidth: 0, font: 'inherit', border: 1, borderRadius: 1,
            bgcolor: 'background.paper', color: 'text.primary', borderColor: 'divider' }}>
          <option value="">削除済み以外</option>
          {Object.entries(labels).map(([status, label]) => <option key={status} value={status}>{status === 'active' ? '公開設定（期間外含む）' : label}</option>)}
        </Box>
        <Button type="submit" variant="contained" sx={{ mt: 0.5 }}>検索</Button>
        <Box sx={{ gridColumn:'1 / -1', display:'flex', gap:1, flexWrap:'wrap', alignItems:'center' }}>
          <Box component="select" aria-label="並び順" value={draft.sort ?? 'newest'}
            onChange={event=>setDraft({...draft,sort:sortFilter(event.target.value)})}
            sx={{height:48,px:1,minWidth:0,flex:'1 1 150px',font:'inherit',border:1,borderRadius:1,
              bgcolor:'background.paper',color:'text.primary',borderColor:'divider'}}>
            {Object.entries(orders).map(([sort,label])=><option key={sort} value={sort}>{label}</option>)}
          </Box>
          <FormControlLabel label="お気に入りのみ" sx={{minHeight:48,m:0}}
            control={<Checkbox checked={draft.favorite === 'true'} onChange={event =>
              setDraft({ ...draft, favorite: event.target.checked ? 'true' : undefined })} />} />
        </Box>
        {import.meta.env.VITE_WEB_API_ENABLED==='true' &&
          <ClassificationFilters draft={draft} onChange={setDraft} />}
      </Box>
      {failure ? (
        <Alert severity="error" sx={{ mt: 2 }} action={
          <Button color="inherit" onClick={() => setFilters({ ...filters })}>再試行</Button>
        }>{failure}</Alert>
      ) : !page ? <Typography role="status" sx={{ mt: 2 }}>読み込み中…</Typography> : (
        <>
          <Typography role="status" variant="body2" color="text.secondary" sx={{ mt: 2 }}>
            {page.items.length ? `${cursors.length + 1}ページ目・${page.items.length}件（${orders[filters.sort ?? 'newest']}）`
              : filters.q || filters.status || filters.favorite || filters.folderId || filters.tagIds || cursors.length ? '条件に合うリンクがありません。' : 'まだリンクがありません。'}
          </Typography>
          <PageRows items={page.items} writeClipboard={writeClipboard} reload={()=>setFilters({...filters})} />
        </>
      )}
      {(cursors.length > 0 || page?.nextCursor) && (
        <Stack component="nav" aria-label="一覧のページ" direction="row" sx={{ justifyContent: 'space-between', mt: 2 }}>
          <Button disabled={!cursors.length} onClick={() => changePage(cursors.slice(0, -1))}>前へ</Button>
          <Button disabled={!page?.nextCursor}
            onClick={() => page?.nextCursor && changePage([...cursors, page.nextCursor])}>次へ</Button>
        </Stack>
      )}
    </Paper>
  );
}
