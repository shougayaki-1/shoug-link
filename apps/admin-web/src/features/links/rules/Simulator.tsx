import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Alert from '@mui/material/Alert';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import Stack from '@mui/material/Stack';
import { requestQuery,evaluateRules,simulationInput,simulationResult,type DraftRule } from '@shoug-link/admin-contract/rules';
import { webMutation } from '../quick-create/internal.ts';
import { Choice,columns,instant } from './Conditions.tsx';
import { devices,jst,osNames } from './labels.ts';

type Props={rules:DraftRule[];path:string;etag:string;fallback:string;busy:boolean;
  setBusy:(busy:boolean)=>void;stale:()=>void;invalid:boolean};

export function Simulator({rules,path,etag,fallback,busy,setBusy,stale,invalid}:Props) {
  const [values,setValues]=useState(()=>({
    os:'',device:'',language:'',country:'',region:'',query:'',bucket:'0',date:jst(new Date().toISOString()).slice(0,16),
  }));
  const [error,setError]=useState('');
  const [result,setResult]=useState<{label:string;url:string;distribution:string;rules:DraftRule[]}>();
  const change=(name:keyof typeof values)=>(value:string)=>{
    setValues({...values,[name]:value});
    setResult(undefined);
    setError('');
  };
  async function simulate() {
    if (busy || invalid) return;
    setResult(undefined);
    setError('');
    const {os,device,language,country,region,query,bucket,date}=values;
    const params=requestQuery(new URL('https://redirect.invalid/?'+query.replace(/^\?/,'')));
    const input=simulationInput.safeParse({rules,context:{
      instant:instant(date),os:os||undefined,device:device||undefined,language:language.toLowerCase()||undefined,
      country:country.toUpperCase()||undefined,region:region.toUpperCase()||undefined,
      bucket:bucket===''?null:Number(bucket),query:params,
    }});
    if (!input.success) {
      setError('日時・抽選値・言語・国と地域の組み合わせ・クエリの長さを確認してください。');
      return;
    }
    setBusy(true);
    try {
      const {sent,response}=await webMutation(path+'/evaluate','POST',crypto.randomUUID(),input.data,etag);
      if (sent && response.status===412) return stale();
      if (sent && response.status===422) return setError('短縮用ドメインへの転送や無効な条件がないか確認してください。');
      if (!sent || response.status!==200 || response.headers.get('content-type')?.split(';')[0]!=='application/json') throw Error();
      const value=simulationResult.parse(await response.json());
      const context=input.data.context;
      const index=evaluateRules(rules,context);
      const url=index===null?fallback:new URL(rules[index]!.destinationUrl).href;
      if (value.index!==index || url!==value.destinationUrl) throw Error();
      const label=(i:number|null)=>i===null?'デフォルト':'第'+(i+1)+'候補「'+rules[i]!.name+'」';
      const counts=new Map<number|null,number>();
      for (let bucket=0;bucket<100;bucket++) {
        const match=evaluateRules(rules,{...context,bucket});
        counts.set(match,(counts.get(match)??0)+1);
      }
      const distribution=Array.from(counts,([i,count])=>label(i)+' '+count+'%').join('、');
      setResult({label:label(index),url,distribution,rules});
      if (!params) setError('実際の転送と同様に、長さまたは件数が上限を超えたクエリは無視しました。');
    } catch {
      setError('判定を確認できませんでした。接続とログイン状態を確認してください。');
    } finally {setBusy(false);}
  }
  return <Stack spacing={2}>
    <Typography component="h3" variant="h6">転送シミュレーター</Typography>
    <Typography variant="body2">この画面の条件で、転送先だけを確認します。リンクの状態・公開期間は別に適用されます。入力したクエリは判定用に管理APIへ送信されます。</Typography>
    <Box sx={columns}>
      <Choice label="テストするOS" options={{'':'不明',...osNames}} value={values.os} onChange={change('os')} />
      <Choice label="テストする端末" options={{'':'不明',...devices}} value={values.device} onChange={change('device')} />
      <TextField label="優先言語" placeholder="ja" value={values.language} onChange={e=>change('language')(e.target.value)} />
      <TextField label="国コード" placeholder="JP" value={values.country} onChange={e=>change('country')(e.target.value)} />
      <TextField label="地域コード" placeholder="JP-13" value={values.region} onChange={e=>change('region')(e.target.value)} />
      <TextField type="datetime-local" label="アクセス日時（日本時間）" slotProps={{inputLabel:{shrink:true}}}
        value={values.date} onChange={e=>change('date')(e.target.value)} />
      <TextField type="number" label="抽選値（0〜99）" slotProps={{htmlInput:{min:0,max:99}}}
        value={values.bucket} onChange={e=>change('bucket')(e.target.value)} />
      <TextField label="クエリ" placeholder="via=sample" autoComplete="off"
        value={values.query} onChange={e=>change('query')(e.target.value)} />
    </Box>
    <Button onClick={simulate} disabled={busy||invalid} variant="outlined">転送先を判定</Button>
    {error && <Alert severity={result?.rules===rules?"warning":"error"}>{error}</Alert>}
    {result?.rules===rules && <Alert severity="success" role="status">
      <Typography sx={{fontWeight:600}}>判定結果　{result.label}</Typography>
      <Typography dir="ltr" sx={{overflowWrap:'anywhere'}}>{result.url}</Typography>
      <Typography variant="body2">同じ条件での配分　{result.distribution}</Typography>
    </Alert>}
  </Stack>;
}
