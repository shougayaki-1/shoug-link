import { z } from 'zod';

const os=z.enum(['ios','android','windows','macos','linux']);
const device=z.enum(['mobile','tablet','desktop']);
const country=z.string().regex(/^[A-Z]{2}$/).refine(s=>s!=='XX');
const region=z.string().regex(/^[A-Z]{2}-[A-Z0-9]{1,3}$/);
const language=z.string().regex(/^[a-z]{2,3}$/);
const instant=z.iso.datetime({precision:3}).refine(s=>Number.isFinite(Date.parse(s)));
const clock=z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const key=z.string().regex(/^[a-zA-Z0-9_.~-]{1,64}$/);
const text=z.string().max(256).regex(/^[^\u0000-\u001f\u007f]*$/);

function matchField<T extends string,V extends z.ZodType>(field:T,value:V) {
  return z.union([
    z.strictObject({field:z.literal(field),operator:z.literal('equals'),value}),
    z.strictObject({field:z.literal(field),operator:z.literal('in'),value:value.array().min(1).max(12)}),
  ]);
}

export const predicate=z.union([
  matchField('device.os',os), matchField('device.type',device),
  matchField('geo.country',country), matchField('geo.region',region), matchField('language',language),
  matchField('weekday',z.number().int().min(0).max(6)),
  z.strictObject({field:z.literal('time'),operator:z.literal('between'),start:clock,end:clock})
    .refine(v=>v.start!==v.end),
  z.strictObject({field:z.literal('period'),operator:z.literal('between'),start:instant,end:instant})
    .refine(v=>v.start<v.end),
  z.strictObject({field:z.literal('query'),key,operator:z.literal('equals'),value:text}),
  z.strictObject({field:z.literal('percentage'),operator:z.literal('below'),value:z.number().int().min(1).max(100)}),
]);
const operator=z.enum(['AND','OR']);
const subgroup=z.strictObject({operator,conditions:predicate.array().min(1).max(8)});
export const expression=z.strictObject({
  version:z.literal(1),operator,conditions:z.union([predicate,subgroup]).array().min(1).max(8),
}).refine(group=>group.conditions.reduce((n,c)=>n+('conditions' in c?c.conditions.length:1),0)<=16);
export type Predicate=z.output<typeof predicate>;
export type Expression=z.output<typeof expression>;

const target=z.string().min(1).max(4096).refine(value=>{
  if (/[\u0000-\u0020\u007f\\]/.test(value) || !/^https?:\/\/[^/?#]+/i.test(value) ||
      /^https?:\/\/[^/?#]*@/i.test(value) || !URL.canParse(value)) return false;
  const url=new URL(value);
  return !url.username && !url.password && url.href.length<=4096;
});
const id=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const rule=z.strictObject({
  id, name:z.string().min(1).max(96).regex(/^[^\u0000-\u001f\u007f]+$/).refine(s=>s.trim().length>0),
  enabled:z.boolean(), conditions:expression, destinationUrl:target,
});
function uniqueIds(rules:{id?:string}[]) {
  const ids=rules.flatMap(rule=>rule.id?[rule.id]:[]);
  return ids.length===new Set(ids).size;
}
export const savedRules=rule.array().max(12).refine(uniqueIds);
export const rulesInput=z.strictObject({rules:rule.partial({id:true}).array().max(12).refine(uniqueIds)});
export const rulesView=z.strictObject({linkId:id,revision:z.number().int().positive(),defaultDestinationUrl:target,rules:savedRules});
export const ruleContext=z.strictObject({
  os:os.optional(),device:device.optional(),country:country.optional(),region:region.optional(),
  language:language.optional(),instant,bucket:z.number().int().min(0).max(99),
  query:z.strictObject({key,value:text}).array().max(32).optional(),
}).refine(c=>!c.region||c.region.startsWith(c.country+'-'));
export const simulationInput=rulesInput.extend({context:ruleContext});
export const simulationResult=z.strictObject({
  index:z.number().int().min(0).max(11).nullable(),destinationUrl:target,
});
export type RuleContext=z.output<typeof ruleContext>;
export type RulesView=z.output<typeof rulesView>;
export type RulesInput=z.output<typeof rulesInput>;
export type DraftRule=RulesInput['rules'][number];

export function evaluateRules(rules:DraftRule[],context:RuleContext) {
  const when=Date.parse(context.instant);
  const local=new Date(when+9*3_600_000);
  const time=local.toISOString().slice(11,16);
  const fields={
    'device.os':context.os,'device.type':context.device,'language':context.language,
    'geo.country':context.country,'geo.region':context.region,'weekday':local.getUTCDay(),
  };
  function test(condition:Predicate):boolean {
    switch (condition.field) {
      case 'time':return condition.start<condition.end
        ? time>=condition.start && time<condition.end
        : time>=condition.start || time<condition.end;
      case 'period':return context.instant>=condition.start && context.instant<condition.end;
      case 'percentage':return context.bucket<condition.value;
      case 'query':{
        const found=context.query?.filter(pair=>pair.key===condition.key);
        return found?.length===1 && found[0]?.value===condition.value;
      }
      default:{
        const value=fields[condition.field];
        if (value===undefined) return false;
        return condition.operator==='equals'?condition.value===value:condition.value.some(v=>v===value);
      }
    }
  }
  function group(node:Expression|z.output<typeof subgroup>):boolean {
    const matches=(entry:Expression['conditions'][number]):boolean=>'conditions' in entry?group(entry):test(entry);
    return node.operator==='AND'?node.conditions.every(matches):node.conditions.some(matches);
  }
  const index=rules.findIndex(rule=>rule.enabled && group(rule.conditions));
  return index===-1?null:index;
}

// Shadowing warnings are advisory; a deliberate catch-all is permitted.
export function shadowedRules(rules:DraftRule[]) {
  const shadows:number[]=[];
  const seen=new Set<string>();
  let matchedAll=false;
  for (const [index,rule] of rules.entries()) {
    if (!rule.enabled) continue;
    const fingerprint=JSON.stringify(rule.conditions);
    if (matchedAll || seen.has(fingerprint)) shadows.push(index);
    seen.add(fingerprint);
    const conditions=rule.conditions;
    if (conditions.conditions.some(c=>'field' in c && c.field==='percentage' && c.value===100)
        && (conditions.operator==='OR'||conditions.conditions.length===1)) matchedAll=true;
  }
  return shadows;
}
