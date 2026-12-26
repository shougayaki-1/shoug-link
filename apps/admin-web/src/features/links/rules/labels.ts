import type { DraftRule,Predicate,Expression } from '@shoug-link/admin-contract/rules';
export const fields:Record<Predicate['field'],string>={
  'device.os':'OS','device.type':'端末','geo.country':'国','geo.region':'地域',
  language:'優先言語',weekday:'曜日',time:'時間帯',period:'期間',query:'クエリ',percentage:'割合',
};
export const days=['日','月','火','水','木','金','土'];
export const osNames={ios:'iOS',android:'Android',macos:'macOS',windows:'Windows',linux:'Linux'};
export const devices={mobile:'スマートフォン',tablet:'タブレット',desktop:'パソコン'};
export function jst(value:string) {
  const ms=Date.parse(value)+9*3_600_000;
  return Number.isFinite(ms)?new Date(ms).toISOString().slice(0,-1):'';
}

function conditionText(c:Predicate):string {
  switch (c.field) {
    case 'percentage': return '抽選値 '+c.value+'% 未満';
    case 'period': return jst(c.start).replace('T',' ')+' ～ '+jst(c.end).replace('T',' ')+'（日本時間）';
    case 'time': return c.start+' ～ '+c.end+'（日本時間）';
    case 'query': return 'クエリ '+c.key+' = '+c.value;
    default:{
      const values=Array.isArray(c.value)?c.value:[c.value];
      const names=values.map(value=>{
        if (typeof value==='number') return days[value]+'曜';
        if (c.field==='device.type') return devices[value as keyof typeof devices];
        if (c.field==='device.os') return osNames[value as keyof typeof osNames];
        return value;
      });
      return fields[c.field]+' '+names.join(' / ');
    }
  }
}

export function expressionText(group:Pick<Expression,'operator'|'conditions'>):string {
  return group.conditions.map(c=>'conditions' in c?'（'+expressionText(c)+'）':conditionText(c))
    .join(group.operator==='AND'?' かつ ':' または ');
}

export function ruleText(rule:DraftRule,index:number) {
  return (index+1)+'　'+rule.name+(rule.enabled?'':'（無効）')+'\n'+expressionText(rule.conditions)+'\n→ '+rule.destinationUrl;
}
