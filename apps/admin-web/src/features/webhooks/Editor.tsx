import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { subscription, type Subscription, type Webhook } from '@shoug-link/admin-contract/webhooks';
import { eventNames, type Change } from './model.ts';

export type Edit={hook?:Webhook;mode:'new'|'edit'|'rotate'|'delete'};
const titles={new:'Webhook の登録',edit:'購読設定の変更',rotate:'署名鍵の更新',delete:'Webhook の削除'};
const field={width:'100%',boxSizing:'border-box',minHeight:48,font:'inherit',p:1.5,bgcolor:'background.paper',
  border:1,borderColor:'divider',borderRadius:2,color:'text.primary','&:focus-visible':{outline:'2px solid',outlineColor:'primary.main'}};
const row={display:'flex',alignItems:'center',gap:1,minHeight:48};
const generate=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');

export function Editor({edit,submit,cancel,locked}:{
  edit:Edit;submit:(change:Change)=>void;cancel:()=>void;locked:boolean;
}) {
  const {hook,mode}=edit;
  const [name,setName]=useState(hook?.name??'');
  const [endpoint,setEndpoint]=useState('');
  const [signingSecret,setKey]=useState('');
  const [visible,show]=useState(false);
  const [confirmed,confirm]=useState(false);
  const [events,setEvents]=useState<Subscription[]>(hook?.events??['link.created']);
  const [enabled,enable]=useState(hook?.enabled??false);
  const needsSecret=mode==='rotate' || mode==='new';
  const settings=mode==='edit' || mode==='new';
  const changeKey=(value:string)=>{setKey(value);confirm(false);};
  const title=titles[mode];
  function save() {
    if (locked || (settings && !events.length) || (needsSecret && !confirmed)) return;
    const path='/webhooks/'+hook?.id,etag=hook?.etag,hookId=hook?.id;
    if (mode==='delete') return submit({method:'DELETE',path,etag,hookId,message:'設定を削除しました。'});
    if (mode==='rotate') return submit({method:'POST',path:path+'/rotate-secret',etag,hookId,
      body:{signingSecret},message:'署名鍵を更新しました。'});
    const body={events,enabled,name};
    if (mode==='new') return submit({method:'POST',path:'/webhooks',body:{...body,endpoint,signingSecret},
      message:'Webhook を登録しました。'});
    submit({method:'PATCH',path,etag,hookId,body,message:'購読設定を更新しました。'});
  }
  return <Stack component="form" autoComplete="off" onSubmit={event=>{event.preventDefault();save();}}
    sx={{p:2,gap:2,minWidth:0,border:1,borderColor:'divider',borderRadius:3,bgcolor:'background.paper'}}>
    <Typography component="h2" variant="h6">{title}</Typography>
    {hook && <Typography sx={{overflowWrap:'anywhere'}}>{hook.name} · {hook.host}</Typography>}
    {settings && <>
      <Box component="label">設定名
        <Box component="input" sx={field} maxLength={80} required value={name} disabled={locked}
          onChange={e=>setName(e.target.value)} />
      </Box>
      {mode==='new' && <Box component="label">送信先 URL（HTTPS）
        <Box component="input" type="password" inputMode="url" autoComplete="off" spellCheck={false}
          sx={field} required maxLength={2048} value={endpoint} disabled={locked} onChange={e=>setEndpoint(e.target.value)} />
      </Box>}
      <Box component="fieldset" sx={{minWidth:0,m:0,borderRadius:2,borderColor:'divider'}} disabled={locked}>
        <legend>購読するイベント</legend>
        <Box sx={{display:'grid',gridTemplateColumns:{xs:'1fr',sm:'repeat(3,minmax(0,1fr))'}}}>
          {subscription.options.map(event=><Box key={event} component="label" sx={row}>
            <input type="checkbox" checked={events.includes(event)} onChange={e=>setEvents(
              e.target.checked?[...events,event]:events.filter(x=>x!==event))} />
            {eventNames[event]}
          </Box>)}
        </Box>
        {!events.length && <Typography role="alert">イベントを 1 件以上選んでください。</Typography>}
      </Box>
      <Box component="label" sx={row}><input type="checkbox" checked={enabled} disabled={locked}
        onChange={e=>enable(e.target.checked)} />イベントを受け付ける</Box>
      {hook && <Typography variant="body2">購読を外すと、対象の配信待ちや失敗済みの通知は再送できなくなります。</Typography>}
    </>}
    {needsSecret && <>
      <Box component="label">{mode==='new'?'署名鍵':'新しい署名鍵'}（小文字の 16 進数 64 桁）
        <Box component="input" type={visible?'text':'password'} autoComplete="new-password" spellCheck={false}
          required pattern="[a-f0-9]{64}" maxLength={64} sx={field} value={signingSecret} disabled={locked}
          onChange={e=>changeKey(e.target.value)} />
      </Box>
      <Box sx={{...row,flexWrap:'wrap'}}>
        <Button type="button" variant="outlined" disabled={locked} onClick={()=>changeKey(generate())}>署名鍵を生成</Button>
        <Button type="button" onClick={()=>show(v=>!v)}>{visible?'鍵を隠す':'鍵を表示'}</Button>
      </Box>
      <Typography variant="body2">受信側にも同じ鍵が必要です。保存後にこの画面で読み出すことはできません。</Typography>
      <Box component="label" sx={row}>
        <input type="checkbox" checked={confirmed} disabled={locked || !/^[a-f0-9]{64}$/.test(signingSecret)}
          onChange={e=>confirm(e.target.checked)} />署名鍵を安全な場所に保存しました
      </Box>
    </>}
    {mode==='delete' && <Typography>署名鍵と送信先を削除します。保留中の通知も取り消されます。</Typography>}
    <Box sx={{...row,flexWrap:'wrap'}}>
      <Button type="submit" variant="contained" color={mode==='delete'?'error':'primary'}
        disabled={locked || (needsSecret&&!confirmed) || (settings && (!events.length || !name.trim()))}>
        {mode==='delete'?'削除を確定':'保存する'}
      </Button>
      <Button type="button" disabled={locked} onClick={cancel}>キャンセル</Button>
    </Box>
  </Stack>;
}
