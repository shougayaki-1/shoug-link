import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requestQuery,evaluateRules, rulesInput, ruleContext, shadowedRules } from '../dist/rules.js';

const ctx={instant:'2026-12-26T15:00:00.000Z',os:'ios',device:'mobile',country:'JP',
  region:'JP-13',language:'ja',bucket:45,query:[{key:'channel',value:'mail'}]};
const eq=(field,value)=>({field,operator:'equals',value});
const rule=(conditions,operator='AND')=>({enabled:true,name:'条件',destinationUrl:'https://destination.test/',
  conditions:{version:1,operator,conditions}});
const percentage=value=>({field:'percentage',operator:'below',value});
const input=(...rules)=>rulesInput.parse({rules}).rules;

test('rules evaluate the first enabled match, including nested AND/OR; missing data never matches',()=>{
  const nested=rule([eq('device.os','ios'),{operator:'OR',conditions:[
    {field:'geo.country',operator:'in',value:['AU','GB']},eq('geo.region','JP-13'),
  ]},eq('language','ja')]);
  const other=rule([eq('device.type','mobile')]);
  const rules=input({...nested,enabled:false},nested,other);
  assert.equal(evaluateRules(rules,ctx),1);
  assert.equal(evaluateRules(rules,{...ctx,region:undefined}),2);
  assert.equal(evaluateRules(rules,{...ctx,device:undefined,language:undefined}),null);
  assert.equal(evaluateRules([],ctx),null);
  assert.deepEqual(shadowedRules([nested,other,nested,rule([percentage(100)]),other]),[2,4]);
});

test('JST weekday and overnight clock window; UTC absolute intervals are start inclusive and end exclusive',()=>{
  const night=rule([eq('weekday',0),{field:'time',operator:'between',start:'22:00',end:'01:00'}]);
  const period=rule([{field:'period',operator:'between',start:ctx.instant,end:'2026-12-27T00:00:00.000Z'}]);
  const rules=input(night,period);
  const match=instant=>evaluateRules(rules,{...ctx,instant});
  assert.equal(match('2026-12-26T14:59:59.999Z'),null);
  assert.equal(match(ctx.instant),0);
  assert.equal(match('2026-12-26T16:00:00.000Z'),1);
  assert.equal(match('2026-12-27T00:00:00.000Z'),null);
  assert.equal(match('2026-12-27T13:00:00.000Z'),0);
});

test('exact query values reject ambiguous keys and a single shared bucket supports cumulative allocation',()=>{
  const rules=input(rule([{field:'query',operator:'equals',key:'channel',value:'mail'}]),rule([percentage(20)]),rule([percentage(50)]));
  assert.equal(evaluateRules(rules,ctx),0);
  const repeated={...ctx,query:[...ctx.query,...ctx.query]};
  const outcomes=Array.from({length:100},(_,bucket)=>evaluateRules(rules,{...repeated,bucket}));
  assert.deepEqual([1,2,null].map(index=>outcomes.filter(n=>n===index).length),[20,30,50]);
});

test('bounded typed conditions and safe destinations reject invalid or executable input',()=>{
  const leaf=eq('language','ja');
  for (const invalid of [eq('device.os','iOS'),percentage(0),percentage(101),{...leaf,pattern:'*'},
    {field:'time',operator:'between',start:'08:00',end:'08:00'},eq('weekday',7),
    {operator:'AND',conditions:[{operator:'OR',conditions:[leaf]}]},eq('geo.country','XX'),
    {field:'query',key:'q',operator:'regex',value:'.+'}]) assert.throws(()=>input(rule([invalid])));
  assert.throws(()=>input(rule([])));
  assert.throws(()=>input(...Array(13).fill(rule([leaf]))));
  for (const destinationUrl of ['data:text/html,test','https://user@destination.test/','https://destination.test/\r\n',
    'http:invalid','https://example.test\\anything']) assert.throws(()=>input({...rule([leaf]),destinationUrl}));
  for (const extra of [{country:'US'},{bucket:100},{instant:'invalid'},{ip:'127.0.0.1'}]) {
    assert.equal(ruleContext.safeParse({...ctx,...extra}).success,false);
  }
});

test('incoming query boundaries use the original URL, excluding fragments and refusing truncation',()=>{
  const query=raw=>requestQuery(new URL('https://short.test/abc?'+raw));
  assert.deepEqual(query('via=app#fragment'),[{key:'via',value:'app'}]);
  assert.deepEqual(query('via=app%23fragment'),[{key:'via',value:'app#fragment'}]);
  assert.equal(query('via=app&extra='+'%61'.repeat(1500)),undefined);
  assert.equal(query('key='+'a'.repeat(4091)).length,1);
  assert.equal(query('key='+'a'.repeat(4092)),undefined);
  assert.equal(query('k=v&'.repeat(32)).length,32);
  assert.equal(query('k=v&'.repeat(33)),undefined);
});
