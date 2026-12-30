import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {operationsReport,syntheticExample} from '../scripts/operations-report.mjs';

const now=Date.parse('2026-12-30T10:00:00Z');
const day=86400000;
const script=fileURLToPath(new URL('../scripts/operations-report.mjs',import.meta.url));

const entry=ms=>({capturedAt:new Date(ms).toISOString(),pairVerified:true,keyVerified:true,externalVerified:true});
const reading=(used,limit,nowMs=now)=>({used,limit,observedAt:new Date(nowMs).toISOString()});
const goodInput=()=>{
  const times=new Set();
  for(let n=0;n<7;n++)times.add(now-day*n);
  for(let n=1;n<4;n++)times.add(now-day*7*n);
  for(let n=1;n<12;n++)times.add(Date.UTC(2026,11-n,1,10));
  return {source:'declared',backup:[...times].map(entry),usage:{
    maxAgeSeconds:120,dailyRowsRead:reading(1,10),dailyRowsWritten:reading(2,10),
    accountBytes:reading(40,100),coreBytes:reading(12,50),analyticsBytes:reading(15,50),
  }};
};

test('fully reported intervals and capacity use the existing canonical checks',()=>{
  const {html,needsReview}=operationsReport(goodInput(),now);
  assert.equal(needsReview,false);
  for(const wanted of ['手入力の申告','現在の保持条件を充足（申告上）','7 / 7','4 / 4','12 / 12',
    '40%','残量：60 バイト','2026-12-31 10:00:00 UTC','過去の取得間隔は評価していません']) {
    assert.ok(html.includes(wanted),wanted);
  }
});

test('unknown, contradictory, overdue and historical data do not read as normal',()=>{
  const {html,needsReview}=operationsReport(syntheticExample(now),now);
  assert.equal(needsReview,true);
  for(const wanted of ['合成例','期限超過','2026-12-29 04:00:00 UTC','2026-12-30 04:00:00 UTC','最新取得の未確認項目：外部複製',
    '過去に24時間を超えた区間があります','超過 1時間0分','残量：5 行','使用量不明',
    '総上限の少なくとも 95%（P1）','総残量は不明']) {
    assert.ok(html.includes(wanted),wanted);
  }
  const input=goodInput();
  input.usage.accountBytes=reading(15,100);
  input.usage.coreBytes=reading(45,50);
  input.usage.analyticsBytes=reading(50,60);
  input.usage.dailyRowsWritten=reading(96,100,now-day);
  const contradictory=operationsReport(input,now);
  assert.equal(contradictory.needsReview,true);
  for(const wanted of ['総容量と同時点のDB小計に矛盾あり','再計測の優先度 P1','過去の警戒：P1','残量：不明']) {
    assert.ok(contradictory.html.includes(wanted),wanted);
  }
  assert.doesNotMatch(contradictory.html,/残量：85 バイト|残量：4 行/);
});

test('historical delay is shown even when current retention is complete',()=>{
  const input=goodInput();
  input.backup={allCapturesSince:new Date(now-day*9).toISOString(),records:input.backup};
  const {html,needsReview}=operationsReport(input,now);
  assert.equal(needsReview,true);
  assert.ok(html.includes('現在の保持条件を充足（申告上）'));
  assert.ok(html.includes('過去に24時間を超えた区間があります'));
});

test('no data means unconfirmed and no live or actionable affordance',()=>{
  const {html,needsReview}=operationsReport({source:'declared'},now);
  assert.equal(needsReview,true);
  assert.ok(html.includes('世代台帳の申告なし'));
  assert.ok(html.includes('使用量の申告なし'));
  assert.doesNotMatch(html,/<(?:script|img|form|input|button|a)\b|https?:/i);
});

test('strict source, timestamped usage and CLI failures never echo input',()=>{
  assert.throws(()=>operationsReport({source:'actual'},now));
  assert.throws(()=>operationsReport({source:'declared',usage:{}},now));
  assert.throws(()=>operationsReport({source:'declared',backup:[{capturedAt:'invalid',pairVerified:true,keyVerified:true,externalVerified:true}]},now));
  const bad=['{"source":"declared","source":"synthetic"}','{"source":"declared","extra":"PRIVATE_FIXTURE"}',
    '{"source":"declared","usage":{"maxAgeSeconds":60,"coreBytes":{"used":123,"used":0}}}'];
  for(const input of bad){
    const out=spawnSync(process.execPath,[script],{input,encoding:'utf8'});
    assert.equal(out.status,2);
    assert.equal(out.stdout,'');
    assert.doesNotMatch(out.stderr,/PRIVATE_FIXTURE/);
  }
  const example=spawnSync(process.execPath,[script,'--example'],{encoding:'utf8'});
  assert.equal(example.status,1);
  assert.equal(example.stderr,'');
  assert.match(example.stdout,/合成例/);
  const empty=spawnSync(process.execPath,[script],{input:'{"source":"declared"}',encoding:'utf8'});
  assert.equal(empty.status,1);
  assert.match(empty.stdout,/世代台帳の申告なし/);
});
