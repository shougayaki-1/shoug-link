import { useEffect,useMemo,useRef,useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import FormControlLabel from '@mui/material/FormControlLabel';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { expression,rulesMatch,unconditional,ruleSetFits,rulesInput,rulesView,shadowedRules,type DraftRule } from '@shoug-link/admin-contract/rules';
import { parseDestination } from '../quick-create/model.ts';
import { rulesRestricted, webMutation } from '../quick-create/internal.ts';
import type { ListItem } from '../list/model.ts';
import { Conditions,newPredicate } from './Conditions.tsx';
import { Simulator } from './Simulator.tsx';
import { expressionText } from './labels.ts';

type Card={key:string;rule:DraftRule};
type Props={item:ListItem;reload:()=>void};
type Submission={key:string;rules:DraftRule[]};
const json=(response:Response)=>response.headers.get('content-type')?.split(';')[0]==='application/json';
const host=(url:string)=>new URL(url).hostname.replace(/\.+$/,'');
const makeCard=(rule:DraftRule):Card=>({key:rule.id??crypto.randomUUID(),rule});

function warning(rule:DraftRule,shortUrl:string) {
  if (!rule.name.trim() || rule.name.length>96) return '名前を1〜96文字で入力してください。';
  if (!parseDestination(rule.destinationUrl)) return '転送先にHTTPまたはHTTPSのURLを入力してください。';
  if (host(rule.destinationUrl)===host(shortUrl)) return 'ループを防ぐため、短縮用ドメインは指定できません。';
  if (!expression.safeParse(rule.conditions).success) return '条件を確認してください。各条件に値が必要です。割合は1〜100の整数、条件は合計16個までです。';
  return '';
}

function Editor({item,close}:{item:ListItem;close:(refresh:boolean)=>void}) {
  const path='/internal/api/links/'+item.id+'/rules';
  const [cards,setCards]=useState<Card[]>();
  const [initial,setInitial]=useState('');
  const [error,setError]=useState('');
  const [refresh,setRefresh]=useState(false);
  const [busy,setBusy]=useState(false);
  const [pending,setPending]=useState<Submission>();
  const [saved,setSaved]=useState(false);
  const saving=useRef(false);
  const [focus,setFocus]=useState('');
  const [notice,setNotice]=useState('');
  const [collapsed,setCollapsed]=useState(new Set<string>());
  const [discard,setDiscard]=useState(false);
  const [showSimulation,setSimulation]=useState(false);

  function stale() {
    setError('別の変更がありました。一覧から最新の設定を取得してください。');
    setRefresh(true);
    setPending(undefined);
  }
  useEffect(()=>{
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]);
    async function load() {
      const response=await fetch(path,{headers:{'X-Shoug-Web':'1'},credentials:'same-origin',mode:'same-origin',
        redirect:'error',referrerPolicy:'no-referrer',cache:'no-store',signal});
      if (response.status!==200 || !json(response)) throw Error();
      const value=rulesView.parse(await response.json());
      if (controller.signal.aborted) return;
      if (value.linkId!==item.id || value.revision!==item.revision || value.defaultDestinationUrl!==item.destinationUrl ||
          response.headers.get('etag')!==item.etag) return stale();
      setInitial(JSON.stringify(value.rules));
      setCards(value.rules.map(makeCard));
      setCollapsed(new Set(value.rules.map(r=>r.id)));
    }
    load().catch(()=>{
      if (!controller.signal.aborted) {
        setError('設定を取得できません。接続・ログイン状態と利用権限を確認してください。');
        setRefresh(true);
      }
    });
    return ()=>controller.abort();
  },[path,item]);
  useEffect(()=>{
    if (focus) document.getElementById('rule-'+focus)?.focus();
  },[focus]);

  const rules=useMemo(()=>cards?.map(card=>card.rule)??[],[cards]);
  const warnings=rules.map(rule=>warning(rule,item.shortUrl));
  const fits=ruleSetFits(rules);
  const invalid=!rulesInput.safeParse({rules}).success || warnings.some(Boolean);
  const shadows=shadowedRules(rules);
  const dirty=!!cards && initial!==JSON.stringify(rules);
  const locked=busy || !!pending || refresh || saved;
  function cancel() {
    if (busy) return;
    if (dirty && !pending && !saved && !refresh && !discard) return setDiscard(true);
    close(refresh || saved || !!pending);
  }
  function change(next:Card[],target?:Card) {
    if (locked) return;
    setCards(next);
    setError('');
    setDiscard(false);
    setNotice('');
    setFocus(target?.key??'');
  }
  function move(i:number,offset:number) {
    if (!cards) return;
    const next=[...cards];
    const card=next.splice(i,1)[0]!;
    next.splice(i+offset,0,card);
    change(next,card);
    setNotice(card.rule.name+'を第'+(i+offset+1)+'候補に移動しました。');
  }
  async function save() {
    if (saving.current || busy || refresh || saved || !dirty || invalid) return;
    saving.current=true;
    setBusy(true);
    setError('');
    const attempt=pending??{rules:rulesInput.parse({rules}).rules,key:crypto.randomUUID()};
    try {
      const {sent,response}=await webMutation(path,'PUT',attempt.key,{rules:attempt.rules},item.etag);
      if (sent && response.status===412) return stale();
      if (!pending && sent && await rulesRestricted(response)) {
        return setError('利用上限またはパスワード保護があるリンクには転送条件を追加できません。');
      }
      if (!pending && sent && [413,422].includes(response.status)) {
        return setError('転送先・条件のサイズと短縮用ドメインへのループを確認してください。');
      }
      if (!sent || response.status!==200 || !json(response)) throw Error();
      const value=rulesView.parse(await response.json());
      if (!rulesMatch(value.rules,attempt.rules) || value.linkId!==item.id || value.revision!==item.revision+1 || value.defaultDestinationUrl!==item.destinationUrl ||
          response.headers.get('etag')!=='"sl-'+item.id+'-v'+value.revision+'"') throw Error();
      setPending(undefined);
      setSaved(true);
    } catch {
      setPending(attempt);
      setError('保存結果を確認できません。同じ内容で再試行するか、一覧を再取得してください。');
    } finally {saving.current=false;setBusy(false);}
  }
  return <Dialog open fullWidth maxWidth="md" onClose={cancel} aria-labelledby="rules-title"
    slotProps={{paper:{sx:{m:{xs:1,sm:4},width:{xs:'calc(100% - 16px)',sm:'calc(100% - 64px)'},overflowWrap:'anywhere'}}}}>
    <DialogTitle id="rules-title">条件別転送</DialogTitle>
    <DialogContent dividers>
      <Stack spacing={2}>
        <Typography dir="ltr">{item.shortUrl}</Typography>
        {saved?<Alert role="status" severity="success">転送条件を保存しました。</Alert>:<>
          <Typography variant="body2">上から最初に一致した有効な候補へ転送します。条件は別名にも共通です。</Typography>
          <Paper variant="outlined" sx={{p:1.5}}>
            <Typography component="h3" sx={{fontWeight:600}}>一致しないときの転送先</Typography>
            <Typography dir="ltr" variant="body2">{item.destinationUrl}</Typography>
          </Paper>
          {!cards && !error && <Typography role="status">読み込み中…</Typography>}
          {cards && <Box component="fieldset" disabled={locked} sx={{p:0,m:0,border:0,minWidth:0}}>
            <Stack spacing={2}>
              {!cards.length && <Typography>現在はすべてデフォルトに転送します。</Typography>}
              {cards.map((card,i)=>{
                const {rule}=card;
                const hidden=collapsed.has(card.key);
                const update=(changes:Partial<DraftRule>)=>change(cards.map(c=>c===card?{...c,rule:{...rule,...changes}}:c));
                return <Paper component="section" aria-labelledby={'rule-'+card.key} key={card.key} variant="outlined"
                  sx={{p:{xs:1.5,sm:2.5},minWidth:0}}>
                  <Stack spacing={2}>
                    <Box sx={{display:'flex',alignItems:'center',gap:1,flexWrap:'wrap'}}>
                      <Typography variant="h6" component="h3" tabIndex={-1} id={'rule-'+card.key}>第{i+1}候補</Typography>
                      <FormControlLabel control={<Switch checked={rule.enabled} onChange={e=>update({enabled:e.target.checked})} />}
                        label="有効" sx={{m:0}} />
                      <Box sx={{display:'flex',flexWrap:'wrap',ml:'auto'}}>
                        <Button disabled={locked||!i} onClick={()=>move(i,-1)}>上へ</Button>
                        <Button disabled={locked||i===cards.length-1} onClick={()=>move(i,1)}>下へ</Button>
                        <Button color="error" onClick={()=>change(cards.filter(c=>c!==card))}>候補を削除</Button>
                      </Box>
                    </Box>
                    <Button aria-expanded={!hidden} onClick={()=>{
                      const next=new Set(collapsed);
                      if (hidden) next.delete(card.key);
                      else next.add(card.key);
                      setCollapsed(next);
                    }}>{hidden?'条件を編集':'条件を折りたたむ'}</Button>
                    {hidden?<Box>
                      <Typography sx={{fontWeight:600}}>{rule.name}</Typography>
                      <Typography variant="body2" dir="ltr">{rule.destinationUrl}</Typography>
                    </Box>:<>
                    <TextField label="候補名" value={rule.name} onChange={e=>update({name:e.target.value})}
                      slotProps={{htmlInput:{maxLength:96}}} />
                    <TextField label="条件に一致した転送先" type="url" autoComplete="off" placeholder="https://example.com/"
                      value={rule.destinationUrl} onChange={e=>update({destinationUrl:e.target.value.trim()})} />
                    <Conditions group={rule.conditions} update={conditions=>update({conditions})} />
                    </>}
                    <Typography variant="body2" color="text.secondary">{expressionText(rule.conditions)}</Typography>
                    {warnings[i] && <Alert severity="info" role="status">{warnings[i]}</Alert>}
                    {rule.enabled && unconditional(rule.conditions) && <Alert severity="warning">この候補はすべてのアクセスに一致します。</Alert>}
                    {shadows.includes(i) && <Alert severity="warning">先の候補が優先されるため、この候補には到達しません。</Alert>}
                  </Stack>
                </Paper>;
              })}
              <Button variant="outlined" disabled={locked||cards.length>=12} onClick={()=>{
                const card=makeCard({name:'候補 '+(cards.length+1),enabled:true,destinationUrl:'',
                  conditions:{version:1,operator:'AND',conditions:[newPredicate()]}});
                change([...cards,card],card);
              }}>転送候補を追加</Button>
              {!fits && <Alert severity="error">保存時の合計サイズが12 KiBを超えます。URLや条件を短くしてください。</Alert>}
              <Button aria-expanded={showSimulation} disabled={locked}
                onClick={()=>setSimulation(v=>!v)}>{showSimulation?'シミュレーターを閉じる':'シミュレーターを開く'}</Button>
              {showSimulation && <Simulator {...{rules,path,busy,setBusy,stale,invalid}} etag={item.etag} fallback={item.destinationUrl} />}
            </Stack>
          </Box>}
        </>}
        {notice && !saved && <Typography role="status">{notice}</Typography>}
      </Stack>
    </DialogContent>
    {error && <Alert severity="error">{error}</Alert>}
    {discard && !refresh && !pending && !saved && <Alert severity="warning"
      action={<Button onClick={()=>setDiscard(false)}>編集を続ける</Button>}>保存していない変更を破棄しますか？</Alert>}
    <DialogActions sx={{flexWrap:'wrap',gap:0.5}}>
      <Button disabled={busy} onClick={cancel}>{refresh||pending?'一覧を再取得':saved?'一覧に戻る':discard?'破棄して閉じる':'閉じる'}</Button>
      {!saved && !refresh && <Button variant="contained" disabled={!dirty||invalid||busy} onClick={save}>
        {pending?'同じ内容で再試行':'転送条件を保存'}</Button>}
    </DialogActions>
  </Dialog>;
}

export function RuleManager({item,reload}:Props) {
  const [open,setOpen]=useState(false);
  return <>
    <Button onClick={()=>setOpen(true)}>条件別転送</Button>
    {open && <Editor item={item} close={refresh=>{setOpen(false);if (refresh) reload();}} />}
  </>;
}
