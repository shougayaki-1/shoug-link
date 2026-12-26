import assert from 'node:assert/strict';
import test from 'node:test';
import {inspectCapture} from '../dist/metadata.js';
import {consumeMetadata,dispatchMetadata} from '../dist/index.js';
import {capture,fixture,html,message,parserEvents} from './fixture.mjs';

const source='https://catalog.example.org/article';
const location=value=>new Response(null,{status:302,headers:{location:value}});
const inspect=(...responses)=>inspectCapture(source,capture(...responses),new AbortController().signal);

test('offline redirect inspection rejects blocked hops, loops, downgrade, missing and excess redirects',async t=>{
  parserEvents(t);
  for (const hops of [
    ['/one','https://admin.example.org/private'],['http://catalog.example.org/insecure'],
    ['/one','/article'],['/1','/2','/3','/4','/5','/6'],
  ]) {
    assert.deepEqual(await inspect(...hops.map(location),html('hidden')),{ok:false,reason:'blocked'});
  }
  assert.equal((await inspect(location('/missing'))).reason,'invalid-response');
  assert.equal((await inspect(html('extra'),html('extra'))).reason,'invalid-response');
  assert.equal((await inspect(...['/1','/2','/3','/4','/5'].map(location),html('Final'))).data.title,'Final');
  const incorrect={protectedHosts:[],responses:[html('private')]};
  assert.equal((await inspectCapture(source,incorrect,new AbortController().signal)).reason,'blocked');
});

test('enforces MIME, encoding, UTF-8 and the 512 KiB streaming limit even without Content-Length',async t=>{
  parserEvents(t);
  const size=512*1024;
  const exact=await inspect(html('x'.repeat(size)));
  assert.equal(exact.data.title.length,512);
  for (const response of [
    html('small',{'content-length':String(size+1)}),
    html('x'.repeat(size+1),{'content-length':'1'}),
    html(new ReadableStream({start(controller) {
      controller.enqueue(new Uint8Array(size/2));
      controller.enqueue(new Uint8Array(size/2+1));
      controller.close();
    }})),
  ]) assert.equal((await inspect(response)).reason,'oversize');
  for (const headers of [
    {'content-type':'text/plain'},{'content-type':'text/html; charset=latin1'},
    {'content-type':'text/html; charset=utf-8; boundary=fake'},{'content-encoding':'gzip'},
  ]) assert.equal((await inspect(html('hidden',headers))).reason,'unsupported-content');
  assert.equal((await inspect(html('x',{'content-length':'7'}))).reason,'invalid-response');
  assert.equal((await inspect(html(new Uint8Array([0xff])))).reason,'invalid-response');
  assert.equal((await inspect(html('   '))).reason,'empty');
});

test('timeout cancels a hanging stream and retries remain bounded even if a transport ignores cancellation',async t=>{
  const controller=new AbortController();
  let cancelled=false;
  const waiting=inspectCapture(source,capture(html(new ReadableStream({cancel(){cancelled=true;}}))),controller.signal);
  controller.abort();
  assert.deepEqual(await waiting,{ok:false,reason:'timeout'});
  assert.equal(cancelled,true);
  const {db,sql,queue,notices,create}=fixture(t);
  await create();
  await dispatchMetadata(db,queue);
  t.mock.timers.enable({apis:['setTimeout']});
  const msg=message(notices[0]);
  let signal,notify;
  const started=new Promise(resolve=>{notify=resolve;});
  const result=consumeMetadata(db,[msg],async(_id,s)=>{
    signal=s;notify();
    return new Promise(()=>{});
  });
  await started;
  t.mock.timers.tick(10_000);
  await result;
  assert.equal(signal.aborted,true);
  assert.deepEqual(msg.events,[30]);
  assert.equal(sql.prepare('SELECT last_error FROM jobs').get().last_error,'timeout');
});

test('title fallback, OGP precedence and normalization never write executable metadata',async t=>{
  parserEvents(t,[{name:'description',content:'Fallback'},
    {property:'OG:DESCRIPTION',content:'   details &lt;unsafe&gt; \u202etest  '},
    {property:'og:title',content:'Example &amp; &#x1F517;'},
    {property:'og:title',content:'duplicate'},
    {property:'og:image',content:'https://hidden.example.org/image'}]);
  const value=await inspect(html('Fallback title'));
  assert.deepEqual(value,{ok:true,data:{title:'Example & 🔗',description:'details unsafe test',siteName:null}});
});
