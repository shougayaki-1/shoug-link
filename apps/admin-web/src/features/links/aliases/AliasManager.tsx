import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import {createAliasInput,type LinkAlias} from '@shoug-link/admin-contract/links';
import type {ListItem} from '../list/model.ts';
import {publicationWarnings,usePublicationState} from '../list/PublicationStatus.tsx';
import {AliasQr} from './AliasQr.tsx';
import {AliasFailure,changeAlias,eligibleAlias,loadAliases,notices,type AliasAction,type AliasData} from './requests.ts';
import {domainAvailable,matchingAliases,type AliasFilter} from './alias-display.ts';

type Props={item:ListItem;badge:ReactNode;reload:()=>void};
type Existing=Extract<AliasAction,{alias:LinkAlias}>;
type Attempt={action:AliasAction;key:string};
const names={create:'追加',pause:'停止',resume:'再開',retire:'削除'};
const urlStyle={fontFamily:'monospace',overflowWrap:'anywhere',userSelect:'all'} as const;
const actionUrl=(action:AliasAction)=>action.kind==='create'
  ? 'https://'+action.domain.hostname+'/'+action.slug : action.alias.shortUrl;

function AliasRow({alias,available,disabled,choose,qr,warning}:{
  alias:LinkAlias;available:boolean;disabled:boolean;choose:(action:Existing)=>void;warning:string;
  qr?: (trigger:HTMLButtonElement)=>void;
}) {
  const notice=useId();
  const reason=!alias.enabled || !available ? 'この別名からは転送されません。'
    : warning ? '主リンクは'+warning : !qr ? '別名の登録を確認できません。配布前に一覧を再取得してください。' : '';
  const text=useRef<HTMLParagraphElement>(null);
  const [status,setStatus]=useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(alias.shortUrl);
      setStatus('コピーしました。');
    } catch {
      if (text.current) window.getSelection()?.selectAllChildren(text.current);
      setStatus('別名URLを選択してコピーしてください。');
    }
  }
  return <Box role="group" aria-label={alias.shortUrl} sx={{borderTop:1,borderColor:'divider',py:1.5}}>
    <Typography color="text.secondary" variant="body2">
      {alias.enabled?'別名の設定は有効':'別名は停止中'}{!available && ' ・ ドメイン利用不可'}
    </Typography>
    <Typography ref={text} dir="ltr" sx={urlStyle}>{alias.shortUrl}</Typography>
    {reason && <Typography id={notice} variant="body2" sx={{mt:0.5}}>{reason}</Typography>}
    <Stack direction="row" sx={{flexWrap:'wrap',gap:0.5,mt:0.5,'& button':{px:{xs:1,sm:1.5},minWidth:48}}}>
      <Button variant="outlined" aria-describedby={reason ? notice : undefined} disabled={disabled} onClick={copy}>コピー</Button>
      <Button variant="outlined" aria-describedby={reason ? notice : undefined} disabled={disabled || !qr}
        onClick={event=>qr?.(event.currentTarget)}>QRコード</Button>
      <Button disabled={disabled || (!alias.enabled && !available)}
        onClick={()=>choose({kind:alias.enabled?'pause':'resume',alias})}>{alias.enabled?'停止':'再開'}</Button>
      <Button color="error" disabled={disabled} onClick={()=>choose({kind:'retire',alias})}>削除</Button>
    </Stack>
    {status && <Typography role="status" variant="body2">{status}</Typography>}
  </Box>;
}

export function AliasManager({item,badge,reload,close}:Props & {close:()=>void}) {
  const small=useMediaQuery('(max-width:599px)');
  const title=useId();
  const heading=useRef<HTMLHeadingElement>(null);
  const trigger=useRef<HTMLButtonElement | null>(null);
  const [qr,setQr]=useState<LinkAlias>();
  const [invalidated,setInvalidated]=useState<keyof typeof notices>();
  // A legacy list may omit the period. Only an explicit null means open-ended.
  const datesKnown=item.startsAt!==undefined && item.expiresAt!==undefined;
  const publication=usePublicationState(item);
  const published=publication==='active' && datesKnown;
  useLayoutEffect(()=>{
    if (qr) heading.current?.focus();
    else if (trigger.current) {
      (trigger.current.disabled || !trigger.current.isConnected ? heading.current : trigger.current)?.focus();
      trigger.current=null;
    }
  },[qr,published]);
  const [attempt,retry]=useState(0);
  const [data,setData]=useState<AliasData>();
  const [error,setError]=useState<keyof typeof notices>();
  const [saved,setSaved]=useState('');
  const [domainId,setDomainId]=useState('');
  const [slug,setSlug]=useState('');
  const [query,setQuery]=useState('');
  const [filter,setFilter]=useState<AliasFilter>('all');
  const [confirm,setConfirm]=useState<Existing>();
  const [pending,setPending]=useState<Attempt>();
  const [conflict,setConflict]=useState<{revision:number;action?:AliasAction}>();
  const [busy,setBusy]=useState(false);
  const sending=useRef(false);
  const dirty=useRef(false);
  useEffect(()=>{
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]);
    setData(undefined);
    setError(undefined);
    loadAliases(item.id,signal).then(result=>{
      if (controller.signal.aborted) return;
      if (result.revision!==item.revision || result.etag!==item.etag) {
        setConflict(previous=>previous??{revision:item.revision});
      }
      setData(result);
      setDomainId(result.domains.find(d=>d.isDefault)?.id??result.domains[0]?.id??'');
    }).catch(reason=>{
      if (!controller.signal.aborted) setError(reason instanceof AliasFailure?reason.reason:'load');
    });
    return ()=>controller.abort();
  },[item.id,item.revision,item.etag,attempt]);

  const needsReload=!!pending || !!conflict || error==='denied' || !!invalidated;
  function dismiss() {
    if (sending.current) return;
    close();
    if (dirty.current || needsReload) reload();
  }
  const blocked=busy || needsReload;
  const domain=data?.domains.find(entry=>entry.id===domainId);
  const valid=createAliasInput.shape.slug.safeParse(slug).success;
  const create:AliasAction|undefined=domain && valid ? {kind:'create',domain,slug:slug.toLowerCase()} : undefined;
  // Never replace the underlying data or change the currently allowed actions.
  const matching=data ? matchingAliases(data.aliases,data.domains,query,filter) : [];

  async function submit(request:Attempt) {
    if (!data || sending.current || conflict || error==='denied') return;
    sending.current=true;
    setBusy(true);
    setSaved('');
    setError(undefined);
    const {action,key}=request;
    try {
      const result=await changeAlias(item.id,data,action,key);
      dirty.current=true;
      setData(result);
      setPending(undefined);
      setConfirm(undefined);
      if (action.kind==='create') {setSlug('');setQuery('');setFilter('all');}
      setSaved('別名URLを'+names[action.kind]+'しました。');
    } catch (reason) {
      const code=reason instanceof AliasFailure?reason.reason:'unknown';
      if (code==='stale') {
        setConflict({revision:data.revision,action});
        setPending(undefined);
        setConfirm(undefined);
        retry(n=>n+1);
      } else {
        setError(code);
        setPending(code==='unknown'||code==='wait'?request:undefined);
        if (code==='denied') { setConfirm(undefined);setData(undefined); }
      }
    } finally {
      sending.current=false;
      setBusy(false);
    }
  }
  const send=(action:AliasAction)=>void submit({action,key:crypto.randomUUID()});
  function choose(action?:Existing) {
    setConfirm(action);
    setError(undefined);
    setSaved('');
  }

  function back() {
    if (invalidated) {
      setData(undefined);
      setSaved('');
      setError(invalidated);
    }
    setQr(undefined);
  }
  return <Dialog open onClose={qr ? back : dismiss} fullScreen={small} fullWidth maxWidth="sm" aria-labelledby={title}>
    <DialogTitle id={title} tabIndex={-1} ref={heading}>
      {qr?'別名URLのQRコード':confirm?'別名URLの'+names[confirm.kind]:'別名URLの管理'}
    </DialogTitle>
    {qr && <DialogContent dividers>
      {data && published ? <AliasQr item={item} data={data} alias={qr} invalidate={setInvalidated} />
        : <Alert severity="warning">{publicationWarnings[publication]}公開中の別名URLを確認できません。別名一覧に戻ってください。</Alert>}
    </DialogContent>}
    <DialogContent dividers sx={{overflowWrap:'anywhere',display:qr?'none':'block'}}>
      {confirm ? <Stack spacing={2}>
        <Typography dir="ltr" sx={urlStyle}>{confirm.alias.shortUrl}</Typography>
        <Typography>{confirm.kind==='retire'
          ?'この別名を削除すると元に戻せません。同じURLは今後も予約され、再利用できません。'
          :confirm.kind==='pause'?'この別名からの転送を停止します。後から再開できます。'
          :'この別名を再び有効にします。リンクの公開状態と期間に従って転送します。'}</Typography>
        <Typography>主URLとほかの別名は変わりません。</Typography>
      </Stack> : <Stack spacing={2}>
        <Box>
          <Stack direction="row" sx={{gap:1,alignItems:'center',mb:0.5}}>
            <Typography variant="subtitle2">主リンク</Typography>{!conflict && !invalidated && badge}
          </Stack>
          <Typography dir="ltr" sx={urlStyle}>{item.shortUrl}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{mt:1}}>
            別名も同じ転送先を使います。主リンクの停止中・期間外や、ドメインが無効な場合は転送されません。
            主リンクの履歴を復元しても、別名の設定は戻りません。
          </Typography>
          {!conflict && !invalidated && <Typography variant="body2" color="text.secondary" sx={{mt:0.5}}>
            アクセス集計と、利用上限を設定した場合の使用回数は、このリンク単位で共有します。別々のリンクとして数えません。
          </Typography>}
        </Box>
        {conflict && <Alert severity="warning">
          {notices.stale} 操作時は第{conflict.revision}版{data?'、現在は第'+data.revision+'版':''}です。
          {conflict.action && <Box>未反映の操作　{names[conflict.action.kind]}<Box dir="ltr" sx={urlStyle}>{actionUrl(conflict.action)}</Box></Box>}
        </Alert>}
        {!data && !error && <Typography role="status">ドメインと別名を読み込み中…</Typography>}
        {data && <>
          {!conflict && (data.domains.length>0 ? <Stack component="form" spacing={1.5}
            sx={{bgcolor:'action.hover',p:2,borderRadius:3,minWidth:0}}
            onSubmit={event=>{event.preventDefault();if (create && !blocked) send(create);}}>
            <Typography component="h3" variant="subtitle1" sx={{fontWeight:700}}>別名を追加</Typography>
            <Box component="label" sx={{display:'grid',gap:0.5,minWidth:0,fontSize:'0.875rem'}}>
              確認済みドメイン
              <Box component="select" disabled={blocked} value={domainId} onChange={event=>{
                setDomainId(event.target.value);setSaved('');setError(undefined);
              }} sx={{width:'100%',minWidth:0,minHeight:48,px:1,border:1,borderRadius:2,borderColor:'divider',
                  color:'text.primary',bgcolor:'background.paper',font:'inherit'}}>
                {data.domains.map(option=><option key={option.id} value={option.id}>
                  {option.hostname}{option.isDefault?'（既定）':''}
                </option>)}
              </Box>
            </Box>
            <TextField label="短縮名" autoComplete="off" disabled={blocked} value={slug} required
              onChange={event=>{setSlug(event.target.value);setSaved('');setError(undefined);}}
              error={!!slug && !valid} helperText="先頭は半角英数字。英数字と - _ を64文字まで使えます。英字は小文字で保存します。"
              slotProps={{htmlInput:{autoCapitalize:'off',spellCheck:false}}} />
            {create && <Typography variant="body2" dir="ltr" sx={urlStyle}>{actionUrl(create)}</Typography>}
            <Button variant="contained" type="submit" disabled={blocked||!create}>別名を追加する</Button>
          </Stack> : <Alert severity="info">新しい別名を追加できるドメインがありません。</Alert>)}
          <Box>
            <Typography component="h3" variant="subtitle1" sx={{fontWeight:700}}>登録済みの別名（{data.aliases.length}件）</Typography>
            {data.aliases.length>0 && !blocked && <Stack spacing={1} sx={{my:1.5}}>
              <TextField label="別名URLを絞り込む" value={query}
                size="small" placeholder="ドメイン・短縮名" autoComplete="off"
                onChange={event=>setQuery(event.target.value)} slotProps={{htmlInput:{dir:'ltr',spellCheck:false}}} />
              <Box component="label" sx={{display:'grid',gap:0.5,fontSize:'0.875rem'}}>
                表示する別名
                <Box component="select" value={filter}
                  onChange={event=>setFilter(event.target.value as AliasFilter)}
                  sx={{width:'100%',minWidth:0,minHeight:48,px:1,border:1,borderRadius:2,borderColor:'divider',
                    color:'text.primary',bgcolor:'background.paper',font:'inherit'}}>
                  <option value="all">すべて</option>
                  <option value="enabled">設定が有効</option>
                  <option value="paused">別名が停止中</option>
                  <option value="domain-unavailable">利用不可のドメイン</option>
                </Box>
              </Box>
              {(query || filter!=='all') && <Stack direction="row" sx={{alignItems:'center',gap:1,flexWrap:'wrap'}}>
                <Typography role="status" variant="body2">{data.aliases.length}件中 {matching.length}件を表示</Typography>
                <Button onClick={()=>{setQuery('');setFilter('all');}}>絞り込みを解除</Button>
              </Stack>}
            </Stack>}
            {!datesKnown && data.aliases.length>0 &&
              <Typography variant="body2">公開期間を確認できないため、別名のQRコードは作成できません。</Typography>}
            {data.aliases.length>0 && !blocked && !matching.length &&
              <Typography variant="body2">条件に合う別名はありません。</Typography>}
            {(blocked ? data.aliases : matching).map(alias=><AliasRow key={alias.id} alias={alias} disabled={blocked} choose={choose}
              warning={publicationWarnings[publication]}
              qr={published && eligibleAlias(data,alias,item.shortUrl) ? button=>{
                trigger.current=button;
                setQr(alias);
              } : undefined}
              available={domainAvailable(alias,data.domains)} />)}
          </Box>
        </>}
      </Stack>}
    </DialogContent>
    {!qr && error && <Alert role="alert" severity="warning" sx={{overflowWrap:'anywhere'}}>{notices[error]}</Alert>}
    {!qr && saved && <Alert role="status" severity="success">{saved}</Alert>}
    <DialogActions sx={{flexWrap:'wrap',gap:0.5}}>
      {qr ? <Button onClick={back}>別名一覧に戻る</Button> : confirm && !pending ? <>
        <Button autoFocus disabled={busy} onClick={()=>choose()}>キャンセル</Button>
        <Button variant="contained" color={confirm.kind==='resume'?'primary':'error'}
          disabled={busy} onClick={()=>send(confirm)}>{names[confirm.kind]}する</Button>
      </> : <>
        <Button disabled={busy} onClick={dismiss}>
          {needsReload?'一覧を再取得':'閉じる'}
        </Button>
        {!data && error && !needsReload && <Button onClick={()=>retry(n=>n+1)}>再読み込み</Button>}
        {pending && <Button variant="contained" disabled={busy} onClick={()=>void submit(pending)}>同じ操作を再試行</Button>}
      </>}
    </DialogActions>
  </Dialog>;
}
