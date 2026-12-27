import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import jsQR from 'jsqr';
import { createAdminClient } from '@shoug-link/admin-sdk';
import { setup, config, assertion } from '../../admin-worker/test/fixture.mjs';
import { run } from '../dist/commands.js';

const secret = 'synthetic-private-value';
const destination = 'https://destination.test/docs?test=' + secret;
const requestId = '00000000-0000-4000-8000-000000000001';

async function directory(t) {
  const home = await mkdtemp(join(tmpdir(),'sl-cli-'));
  t.after(() => rm(home,{ recursive:true, force:true }));
  return home;
}

function session(t) {
  const { app, db } = setup(t, { permissions: [
    'links:read', 'links:create', 'links:update', 'links:delete', 'links:restore',
  ]});
  const api = createAdminClient({
    origin:config.origin, accessToken: async () => secret,
    transport(request) {
      assert.equal(request.headers.get('Authorization'),'Bearer '+secret);
      assert.equal(request.headers.has('cf-access-jwt-assertion'), false);
      request.headers.set('cf-access-jwt-assertion', assertion);
      return app.request(request);
    },
  });
  return { db, api };
}

async function execute(api, argv, extra={}) {
  const out=[], err=[], clipboard=[];
  const code=await run(argv,{
    withApi: task => task(api),
    out: value=>out.push(value), err: value=>err.push(value),
    stdin: async () => destination,
    copy: async text=>{ clipboard.push(text); }, ...extra,
  });
  const stdout=out.join(''), stderr=err.join('');
  assert.ok(!stdout.includes(secret) && !stderr.includes(secret));
  return { code, stdout, stderr, clipboard };
}

test('real entry point prints help, hides unsafe argument values and requires private provisioning',async t=>{
  const home=await directory(t);
  const main=fileURLToPath(new URL('../bin/shoug-link.mjs',import.meta.url));
  const launch=(...argv)=>spawnSync(process.execPath,[main,...argv],{
    env:{HOME:home,USERPROFILE:home},encoding:'utf8',
  });
  const help=launch('--help');
  assert.equal(help.status,0);
  assert.match(help.stdout,/shoug-link/);
  assert.match(help.stdout,/create/);
  assert.equal(help.stderr,'');
  for(const args of [['--token',secret],['create',destination,'--'+secret],['login',secret],['help',secret]]) {
    const rejected=launch(...args);
    assert.equal(rejected.status,2);
    assert.ok(!rejected.stderr.includes(secret) && !rejected.stdout.includes(secret));
  }
  const denied=launch('list','--json');
  assert.equal(denied.status,1);
  assert.equal(denied.stdout,'');
  assert.match(denied.stderr,/Staging/);
  assert.deepEqual(await readdir(home),[]);
});

test('signed API creates, pages, searches, copies and guards edits and destructive operations',async t=>{
  const {api,db}=session(t);
  const json=async (...argv)=>{
    const result=await execute(api,[...argv,'--json']);
    assert.equal(result.code,0,result.stderr);
    assert.equal(result.stderr,'');
    return JSON.parse(result.stdout);
  };
  const create=['create','--stdin','--title','テスト','--slug','first','--request-id',requestId];
  const original=await json(...create);
  assert.equal(original.shortUrl,'https://short.test/first');
  assert.deepEqual(await json(...create),original);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM links').get().n,1);
  assert.equal(db.prepare('SELECT destination_url FROM links').get().destination_url,destination);
  const {id,etag}=original;
  assert.deepEqual(await json('get',id),original);
  const copied=await execute(api,['copy',id]);
  assert.deepEqual(copied.clipboard,[original.shortUrl]);
  assert.equal(copied.stdout,original.shortUrl+'\n');
  const other=await json('create','https://example.test/','--title','other');
  const page=await json('list','--limit','1');
  const next=await json('list','--cursor',page.nextCursor);
  assert.deepEqual([page.items[0].id,next.items[0].id].sort(),[id,other.id].sort());
  const searched=await json('search','テスト');
  assert.deepEqual(searched.items.map(item=>item.id),[id]);
  const paused=await json('pause',id,'--if-match',etag);
  assert.equal(paused.status,'paused');
  const stale=await execute(api,['update',id,'--if-match',etag,'--title','old']);
  assert.equal(stale.code,1);
  assert.match(stale.stderr,/変更されています/);
  const updated=await json('update',id,'--if-match',paused.etag,'--favorite','true');
  assert.equal((await json('list','--favorite')).items[0].id,id);
  for(const op of ['resume','delete','restore','duplicate']) {
    assert.equal((await execute(api,[op,id,'--if-match',updated.etag])).code,2);
  }
  const deleted=await json('delete',id,'--if-match',updated.etag,'--confirm');
  assert.equal(deleted.status,'deleted');
  const restored=await json('restore',id,'--if-match',deleted.etag,'--confirm');
  assert.equal(restored.shortUrl,original.shortUrl);
  assert.equal(restored.status,'paused');
  const resumed=await json('resume',id,'--if-match',restored.etag,'--confirm');
  assert.equal(resumed.status,'active');
  assert.notEqual((await json('duplicate',id,'--if-match',resumed.etag,'--confirm')).id,id);
  db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
  const denied=await execute(api,['get',id,'--json']);
  assert.equal(denied.code,1);
  assert.equal(denied.stdout,'');
  assert.match(denied.stderr,/権限/);
});

test('clipboard failure retains created result; ambiguous writes expose only a reusable operation ID',async t=>{
  const {api,db}=session(t);
  const copied=await execute(api,['create',destination,'--copy','--json'],{
    copy: async()=>{throw Error(secret);},
  });
  assert.equal(copied.code,3);
  assert.equal(JSON.parse(copied.stdout).copied,false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM links').get().n,1);
  const failed=createAdminClient({origin:config.origin,accessToken:async()=>secret,
    transport:async()=>{throw Error(secret);}});
  const uncertain=await execute(failed,['create',destination,'--request-id',requestId]);
  assert.equal(uncertain.code,1);
  assert.equal(uncertain.stdout,'');
  assert.ok(uncertain.stderr.includes('--request-id '+requestId));
  for(const argv of [['list','--limit','0'],['create',destination,'--stdin'],['get','not-an-id'],
    ['create','https://user:pass@example.test'],['update','bad-id','--if-match','*']]) {
    assert.equal((await execute(api,argv)).code,2);
  }
});

function decodeGray(pixels,width) {
  const rgba=new Uint8ClampedArray(width*width*4);
  for (const [i,v] of pixels.entries()) rgba.set([v,v,v,255],i*4);
  return jsQR(rgba,width,width)?.data;
}

test('write new PNG and SVG files encoding only the retrieved short URL, never overwrite',async t=>{
  const {api}=session(t);
  const created=await api.createLink({destinationUrl:destination},requestId);
  const dir=await directory(t);
  for (const format of ['svg','png']) {
    const output=join(dir,'code.'+format);
    const argv=['qr',created.id,'--output',output];
    const generated=await execute(api,argv);
    assert.equal(generated.code,0,generated.stderr);
    const bytes=await readFile(output);
    assert.equal(bytes.includes(secret),false);
    if (format==='png') {
      assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
      const width=bytes.readUInt32BE(16);
      const data=inflateSync(bytes.subarray(41,41+bytes.readUInt32BE(33)));
      const pixels=data.filter((_,i)=>i%(width+1)!==0);
      assert.equal(decodeGray(pixels,width),created.shortUrl);
    } else {
      const svg=bytes.toString();
      const width=Number(/viewBox="0 0 (\d+)/.exec(svg)[1]);
      const pixels=Buffer.alloc(width*width,255);
      for (const [,x,y] of svg.matchAll(/M(\d+),(\d+)h10v10h-10z/g)) {
        for(let n=0;n<10;n++){
          const start=(Number(y)+n)*width+Number(x);
          pixels.fill(0,start,start+10);
        }
      }
      assert.equal(decodeGray(pixels,width),created.shortUrl);
    }
    assert.equal((await execute(api,argv)).code,1);
    assert.deepEqual(await readFile(output),bytes);
  }
});
