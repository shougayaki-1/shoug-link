import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { Predicate,Expression } from '@shoug-link/admin-contract/rules';
import { days,devices,fields,jst,osNames } from './labels.ts';

type Group=Extract<Expression['conditions'][number],{conditions:Predicate[]}>;
const namedDays=Object.fromEntries(days.map((s,i)=>[i,s+'曜日']));
export const columns={display:'grid',gap:1.5,gridTemplateColumns:{xs:'minmax(0,1fr)',sm:'repeat(2,minmax(0,1fr))'}};
export function Choice({label,value,options,onChange}:{
  label:string;value:string;options:Record<string,string>;onChange:(value:string)=>void;
}) {
  return <TextField label={label} select fullWidth value={value} onChange={e=>onChange(e.target.value)}
    slotProps={{inputLabel:{shrink:true},select:{native:true}}}>
    {Object.entries(options).map(([key,title])=><option key={key} value={key}>{title}</option>)}
  </TextField>;
}

export function instant(local:string) {
  if (!local) return '';
  const time=Date.parse(local+'+09:00');
  return Number.isFinite(time)?new Date(time).toISOString():'';
}
export function newPredicate(field:Predicate['field']='device.os'):Predicate {
  const equals='equals' as const;
  switch (field) {
    case 'device.os':return {field,operator:equals,value:'ios'};
    case 'device.type':return {field,operator:equals,value:'mobile'};
    case 'weekday':return {field,operator:equals,value:1};
    case 'geo.country':return {field,operator:equals,value:'JP'};
    case 'geo.region':return {field,operator:equals,value:'JP-13'};
    case 'language':return {field,operator:equals,value:'ja'};
    case 'percentage':return {field,operator:'below',value:50};
    case 'query':return {field,operator:equals,key:'via',value:''};
    case 'time':return {field,operator:'between',start:'09:00',end:'18:00'};
    case 'period':{
      const now=Math.floor(Date.now()/60_000)*60_000;
      return {field,operator:'between',start:new Date(now).toISOString(),end:new Date(now+86400000).toISOString()};
    }
  }
}

const multiHelp={
  'geo.country':'国コード（JP、US など）','geo.region':'地域コード（JP-13 など）','language':'言語コード（ja、en など）',
};
function Operand({condition:c,update}:{condition:Predicate;update:(value:Predicate)=>void}) {
  switch (c.field) {
    case 'time':
    case 'period':return <>
      <Box sx={columns}>{(['start','end'] as const).map(key=>
        <TextField key={key} label={key==='start'?'開始（日本時間）':'終了（日本時間）'}
          type={c.field==='time'?'time':'datetime-local'} fullWidth
          slotProps={{inputLabel:{shrink:true},htmlInput:{step:c.field==='period'?0.001:60}}}
          value={c.field==='time'?c[key]:jst(c[key])}
          onChange={e=>update({...c,[key]:c.field==='time'?e.target.value:instant(e.target.value)})} />)}
      </Box>
      <Typography variant="body2">終了時刻は含みません。{c.field==='time'?'終了を早くすると日付をまたぎます。':''}</Typography>
    </>;
    case 'query':return <Box sx={columns}>
      <TextField label="パラメータ名" value={c.key} onChange={e=>update({...c,key:e.target.value})} />
      <TextField label="一致する値" value={c.value} onChange={e=>update({...c,value:e.target.value})}
        helperText="同じ名前が複数ある場合は不一致" />
    </Box>;
    case 'percentage':return <TextField type="number" value={c.value||''} label="割合（%）"
      slotProps={{htmlInput:{min:1,max:100}}} onChange={e=>update({...c,value:Number(e.target.value)})}
      helperText="全ルールで同じ抽選値を使います。例　20%の次に50%を置くと後者は差分の30%です。" />;
    case 'geo.country':
    case 'geo.region':
    case 'language':return <TextField value={Array.isArray(c.value)?c.value.join(','):c.value}
      label={fields[c.field]} helperText={multiHelp[c.field]+'を半角カンマ区切りで指定'}
      onChange={e=>{
        const values=e.target.value.split(',').map(part=>c.field==='language'?part.trim().toLowerCase():part.trim().toUpperCase());
        update(values.length===1?{...c,operator:'equals',value:values[0]!}:{...c,operator:'in',value:values});
      }} />;
    default:{
      const options=c.field==='device.os'?osNames:c.field==='device.type'?devices:namedDays;
      const values=(Array.isArray(c.value)?c.value:[c.value]).map(String);
      function select(value:string) {
        const next=values.includes(value)?values.filter(v=>v!==value):[...values,value];
        if (c.field==='weekday') {
          update(next.length===1?{field:c.field,operator:'equals',value:Number(next[0])}:
            {field:c.field,operator:'in',value:next.map(Number)});
        } else if (c.field==='device.os'||c.field==='device.type') {
          // Every option comes from the corresponding finite list above.
          update((next.length===1?{field:c.field,operator:'equals',value:next[0]}:
            {field:c.field,operator:'in',value:next}) as Predicate);
        }
      }
      return <Box role="group" aria-label={fields[c.field]+'のいずれか'} sx={{display:'flex',flexWrap:'wrap'}}>
        {Object.entries(options).map(([value,title])=><FormControlLabel key={value} label={title}
          sx={{m:0,mr:1,minHeight:48}} control={<Checkbox checked={values.includes(value)} onChange={()=>select(value)} />} />)}
      </Box>;
    }
  }
}

function Operator({value,update}:{value:Expression['operator'];update:(next:Expression['operator'])=>void}) {
  return <Choice label="条件の組み合わせ" value={value} options={{AND:'すべて一致（AND）',OR:'いずれか一致（OR）'}}
    onChange={v=>update(v==='AND'?'AND':'OR')} />;
}

function Condition({entry,update,remove}:{entry:Predicate;update:(p:Predicate)=>void;remove?:()=>void}) {
  return <Stack spacing={1.5} sx={{borderLeft:3,borderColor:'divider',pl:1.5,minWidth:0}}>
    <Choice label="条件の種類" options={fields} value={entry.field}
      onChange={v=>update(newPredicate(v as Predicate['field']))} />
    <Operand condition={entry} update={update} />
    {remove && <Button sx={{alignSelf:'flex-start'}} onClick={remove}>この条件を外す</Button>}
  </Stack>;
}

function GroupEditor({group,update}:{group:Group;update:(g:Group)=>void}) {
  const items=group.conditions;
  return <Stack spacing={2}>
    <Operator value={group.operator} update={operator=>update({...group,operator})} />
    {items.map((entry,i)=><Condition key={i} entry={entry}
      update={p=>update({...group,conditions:items.map((v,j)=>i===j?p:v)})}
      remove={items.length>1?()=>update({...group,conditions:items.filter((_,j)=>j!==i)}):undefined} />)}
    <Button disabled={items.length>=8} onClick={()=>update({...group,conditions:[...items,newPredicate('language')]})}>グループに条件を追加</Button>
  </Stack>;
}

export function Conditions({group,update}:{group:Expression;update:(g:Expression)=>void}) {
  const items=group.conditions;
  const append=(entry:Predicate|Group)=>update({...group,conditions:[...items,entry]});
  return <Stack spacing={2}>
    <Operator value={group.operator} update={operator=>update({...group,operator})} />
    {items.map((entry,i)=>{
      const replace=(next:Predicate|Group)=>update({...group,conditions:items.map((v,j)=>i===j?next:v)});
      const remove=items.length>1?()=>update({...group,conditions:items.filter((_,j)=>j!==i)}):undefined;
      return 'conditions' in entry?<Box key={i} sx={{p:1.5,border:1,borderColor:'divider',borderRadius:2}}>
        <Typography component="h4" sx={{mb:2}}>グループ {i+1}</Typography>
        <GroupEditor group={entry} update={replace} />
        {remove && <Button onClick={remove}>グループを外す</Button>}
      </Box>:<Condition key={i} entry={entry} update={replace} remove={remove} />;
    })}
    <Box sx={{display:'flex',flexWrap:'wrap',gap:0.5}}>
      <Button disabled={items.length>=8} onClick={()=>append(newPredicate('language'))}>条件を追加</Button>
      <Button disabled={items.length>=8} onClick={()=>append({operator:'OR',conditions:[newPredicate('geo.country')]})}>グループを追加</Button>
    </Box>
  </Stack>;
}
