import test from 'node:test';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import {createAdminClient,compareLinkVersions} from '@shoug-link/admin-sdk';
import {createExternalAdminApi,openapi} from '../dist/index.js';
import redirect from '../../redirect-worker/dist/index.js';
import {setup,config,getKey,assertion,hostname,primary,secondary} from './fixture.mjs';

const permissions=['links:read','links:create','links:update','links:restore'];
const write=(row,key)=>({ifMatch:row.etag,idempotencyKey:key});
const fail=status=>error=>error.failure?.problem?.status===status;
const defaultUrl='https://fallback.test/item?keep=yes#start';
const first={name:'記事',enabled:true,destinationUrl:'https://first.test/event?preserved=1#read',
  conditions:{version:1,operator:'AND',conditions:[
    {field:'device.os',operator:'equals',value:'ios'},
    {operator:'OR',conditions:[
      {field:'language',operator:'equals',value:'ja'},
      {field:'geo.region',operator:'in',value:['JP-13','JP-01']},
    ]},
  ]}};
const second={name:'広告',enabled:true,destinationUrl:'https://second.test/',
  conditions:{version:1,operator:'AND',conditions:[{field:'query',operator:'equals',key:'via',value:'mail'}]}};
const context={os:'ios',device:'mobile',instant:'2026-12-26T00:00:00.000Z',bucket:20,language:'ja',query:[{key:'via',value:'mail'}]};
const ios={'User-Agent':'iPhone Mobile Safari','Accept-Language':'en-US;q=0.1,ja-JP;q=0.8'};
const rules=[first,second];
function fixture(t,options={}) {
  const fixture=setup(t,{permissions,rulesEnabled:true,...options});
  const {db,binding}=fixture;
  const app=options.allRestrictions ? createExternalAdminApi({...config,rulesEnabled:true,strictLimitsEnabled:true,
    passwordProtectionEnabled:true,passwordIntentSecret:randomBytes(32).toString('hex')},binding,getKey) : fixture.app;
  const api=createAdminClient({origin:config.origin,accessToken:async()=>'synthetic',transport(request) {
    request.headers.set('cf-access-jwt-assertion',assertion);
    return app.fetch(request);
  }});
  const effects=()=>['link_versions','audit_logs','outbox_events','idempotency_keys'].map(table=>
    db.prepare('SELECT count(*) n FROM '+table).get().n);
  const request=async (url,expected,{headers={},method='GET',cf,enabled='true',status=302}={})=>{
    const request=new Request(url,{headers,method});
    if (cf) Object.defineProperty(request,'cf',{value:cf});
    const res=await redirect.fetch(request,{CORE_DB:binding,REDIRECT_RULES_ENABLED:enabled});
    assert.equal(res.status,status);
    assert.equal(res.headers.get('location'),expected);
    assert.equal(res.headers.get('cache-control'),'no-store');
    assert.equal(res.headers.get('set-cookie'),null);
    assert.equal((await res.text()).includes('https://'),false);
  };
  return {...fixture,app,api,effects,request};
}

test('incompatible rules and access restrictions are rejected in either order and on restore',async t=>{
  const conflict=error=>error.failure?.problem?.status===409 && error.failure.problem.code==='rules_restricted';
  for (const kind of ['limit','password']) {
    const {api,request,db,effects}=fixture(t,{permissions:[...permissions,'links:password'],allRestrictions:true});
    const link=await api.createLink({destinationUrl:defaultUrl},'create');
    const {id}=link;
    const alias=await api.createLinkAlias(id,{domainId:secondary,slug:'other'},write(link,'alias'));
    const applied=await api.replaceLinkRules(id,{rules},write(alias,'route'));
    const restrict=row=>kind==='limit'
      ? api.setUsageLimit(id,{maxCount:5,requiresConfirmation:false},write(row,'limit'))
      : api.setLinkPassword(id,{password:'Synthetic-only-long-password'},write(row,'protect'));
    const before=effects();
    await assert.rejects(restrict(applied),conflict);
    assert.deepEqual(effects(),before);
    await request(alias.alias.shortUrl+'?via=mail',second.destinationUrl);
    const cleared=await api.replaceLinkRules(id,{rules:[]},write(applied,'clear'));
    const protectedLink=await restrict(cleared);
    const after=effects();
    for (const enabled of [true,false]) {
      await assert.rejects(api.replaceLinkRules(id,{rules:[{...second,enabled}]},
        write(protectedLink,'add-'+enabled)),conflict);
    }
    await assert.rejects(api.restoreLinkVersion(id,applied.revision,write(protectedLink,'restore')),conflict);
    assert.deepEqual(effects(),after);
    assert.equal((await api.getLink(id)).revision,protectedLink.revision);
    assert.equal(db.prepare('SELECT count(*) n FROM redirect_rules').get().n,0);
    if (kind==='limit') assert.equal((await api.getUsageLimit(id)).usedCount,0);
    else assert.equal((await api.getLinkPasswordStatus(id)).passwordProtected,true);
    const released=kind==='limit' ? await api.deleteUsageLimit(id,write(protectedLink,'release'))
      : await api.removeLinkPassword(id,write(protectedLink,'release'));
    await api.restoreLinkVersion(id,applied.revision,write(released,'restore'));
    await request(alias.alias.shortUrl+'?via=mail',second.destinationUrl);
  }
});

test('the batch checks restrictions again even if a competing row appears without a revision bump',async t=>{
  for (const kind of ['rules','limit','password']) {
    let compete;
    const {api,db,effects}=fixture(t,{permissions:[...permissions,'links:password'],allRestrictions:true,
      beforeBatch(){const insert=compete;compete=undefined;insert?.();}});
    const link=await api.createLink({destinationUrl:defaultUrl},'create');
    const {id}=link;
    const before=effects();
    compete=()=>kind==='rules'
      ? db.prepare('INSERT INTO link_usage_limits VALUES (?,1,0,1,1)').run(id)
      : db.prepare('INSERT INTO redirect_rules VALUES (?,?,?,?,?,?,?,?,?)')
        .run(crypto.randomUUID(),id,'synthetic',0,0,JSON.stringify(second.conditions),second.destinationUrl,1,1);
    const action=()=>kind==='rules' ? api.replaceLinkRules(id,{rules},write(link,'save'))
      : kind==='limit' ? api.setUsageLimit(id,{maxCount:5,requiresConfirmation:false},write(link,'limit'))
      : api.setLinkPassword(id,{password:'Synthetic-only-long-password'},write(link,'protect'));
    await assert.rejects(action(),error=>error.failure?.problem?.status===409 && error.failure.problem.code==='rules_restricted');
    assert.deepEqual(effects(),before);
    assert.equal((await api.getLink(id)).revision,link.revision);
    assert.equal(db.prepare('SELECT count(*) n FROM link_credentials').get().n,0);
    assert.equal(db.prepare('SELECT count(*) n FROM link_usage_limits').get().n,Number(kind==='rules'));
    assert.equal(db.prepare('SELECT count(*) n FROM redirect_rules').get().n,Number(kind!=='rules'));
  }
});

test('ordered rules, preview, public GET/HEAD and aliases agree; simulation writes nothing',async t=>{
  const {api,request,effects,db}=fixture(t);
  const link=await api.createLink({destinationUrl:defaultUrl},'create');
  const {id,shortUrl}=link;
  const alias=await api.createLinkAlias(id,{domainId:secondary,slug:'alternate'},write(link,'alias'));
  const initial=await api.getLinkRules(id);
  assert.deepEqual(initial.rules,[]);
  const before=effects();
  assert.deepEqual(await api.evaluateLinkRules(id,{rules,context},initial.etag),{index:0,destinationUrl:first.destinationUrl});
  assert.deepEqual(await api.evaluateLinkRules(id,{rules,context:{...context,os:'android'}},initial.etag),
    {index:1,destinationUrl:second.destinationUrl});
  assert.deepEqual(await api.evaluateLinkRules(id,{rules,context:{...context,os:'linux',query:[]}},initial.etag),
    {index:null,destinationUrl:defaultUrl});
  assert.deepEqual(effects(),before);
  const change=()=>api.replaceLinkRules(id,{rules},write(initial,'save'));
  const [saved,replayed]=await Promise.all([change(),change()]);
  assert.deepEqual(saved,replayed);
  assert.equal(saved.revision,initial.revision+1);
  assert.deepEqual(await api.getLinkRules(id),saved);
  assert.deepEqual(effects(),before.map(n=>n+1));
  await request(shortUrl+'?via=mail&private=discard',first.destinationUrl,{headers:ios});
  await request(shortUrl+'?via=mail',first.destinationUrl,{headers:ios,method:'HEAD'});
  await request(alias.alias.shortUrl+'?via=mail',second.destinationUrl);
  await request(shortUrl+'?via=mail&via=other',defaultUrl);
  await request(shortUrl,defaultUrl,{headers:{'user-agent':'iPhone','cf-ipcountry':'JP','accept-language':'ja;q=0'}});
  await request(shortUrl,first.destinationUrl,{headers:{'user-agent':'iPhone'},cf:{country:'JP',regionCode:'13'}});
  await request(shortUrl,null,{enabled:'false',status:503});
  const created=db.prepare('SELECT created_at FROM redirect_rules WHERE id=?').get(saved.rules[1].id).created_at;
  const reversed=await api.replaceLinkRules(id,{rules:[saved.rules[1],saved.rules[0]]},write(saved,'reorder'));
  assert.equal(db.prepare('SELECT created_at FROM redirect_rules WHERE id=?').get(saved.rules[1].id).created_at,created);
  await request(shortUrl+'?via=mail',second.destinationUrl,{headers:ios});
  const a=await api.getLinkVersion(id,saved.revision);
  const b=await api.getLinkVersion(id,reversed.revision);
  assert.deepEqual(compareLinkVersions(a,b).map(item=>item.field),['rules']);
  assert.deepEqual(a.snapshot.rules,saved.rules);
  assert.deepEqual(await change(),saved);
  await assert.rejects(api.evaluateLinkRules(id,{rules,context},initial.etag),fail(412));
  await assert.rejects(api.replaceLinkRules(id,{rules:[]},write(initial,'stale')),fail(412));
  const cleared=await api.replaceLinkRules(id,{rules:[]},write(reversed,'clear'));
  await request(shortUrl+'?via=mail',defaultUrl,{headers:ios,enabled:'false'});
  const restored=await api.restoreLinkVersion(id,saved.revision,write(cleared,'restore'));
  assert.equal(restored.revision,cleared.revision+1);
  assert.deepEqual((await api.getLinkRules(id)).rules,saved.rules);
  await request(shortUrl+'?via=mail',first.destinationUrl,{headers:ios});
});

test('rules require feature gate, valid targets, scoped IDs, live read and write permissions',async t=>{
  const {api,db,binding,effects,app}=fixture(t);
  const link=await api.createLink({destinationUrl:defaultUrl},'create');
  const id=link.id;
  const off=createExternalAdminApi(config,binding,getKey);
  const headers={authorization:'Bearer synthetic','cf-access-jwt-assertion':assertion};
  const url=hostname+'/links/'+id+'/rules';
  assert.equal((await off.request(url,{headers})).status,503);
  assert.equal((await app.request(url,{method:'PUT',headers})).status,428);
  const before=effects();
  for (const destinationUrl of ['https://SHORT.test./x','https://other-short.test/x']) {
    const bad=[{...first,destinationUrl}];
    await assert.rejects(api.replaceLinkRules(id,{rules:bad},write(link,'cycle')),fail(422));
    await assert.rejects(api.evaluateLinkRules(id,{rules:bad,context},link.etag),fail(422));
  }
  await assert.rejects(api.replaceLinkRules(id,{rules:[{...first,id:primary}]},write(link,'unknown')),fail(422));
  assert.deepEqual(effects(),before);
  const save=()=>api.replaceLinkRules(id,{rules},write(link,'save'));
  await save();
  await assert.rejects(api.replaceLinkRules(id,{rules:[]},write(link,'save')),fail(409));
  db.exec("DELETE FROM principal_permissions WHERE permission='links:update'");
  await assert.rejects(save(),fail(403));
  db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
  await assert.rejects(api.getLinkRules(id),fail(403));
  await assert.rejects(api.evaluateLinkRules(id,{rules,context},link.etag),fail(403));
  assert.deepEqual(effects(),before.map(n=>n+1));
  assert.equal(openapi.paths['/links/{id}/rules/evaluate'].post.operationId,'evaluateLinkRules');
});

test('rule updates roll back on missing rows, revocation at D1 and other late failures',async t=>{
  let revoke=false;
  const {api,db,effects}=fixture(t,{beforeBatch(db){
    if (revoke) db.exec("DELETE FROM principal_permissions WHERE permission='links:update'");
  }});
  const link=await api.createLink({destinationUrl:defaultUrl},'create');
  const saved=await api.replaceLinkRules(link.id,{rules},write(link,'initial'));
  const before=effects();
  const update=()=>api.replaceLinkRules(link.id,{rules:[second]},write(saved,'change'));
  db.exec("CREATE TRIGGER skip_rule BEFORE INSERT ON redirect_rules BEGIN SELECT RAISE(IGNORE); END");
  await assert.rejects(update(),fail(500));
  db.exec('DROP TRIGGER skip_rule');
  assert.deepEqual(await api.getLinkRules(link.id),saved);
  db.exec("CREATE TRIGGER stop_rule BEFORE INSERT ON idempotency_keys BEGIN SELECT RAISE(ABORT,'synthetic'); END");
  await assert.rejects(update(),fail(500));
  db.exec('DROP TRIGGER stop_rule');
  revoke=true;
  await assert.rejects(update(),fail(403));
  assert.deepEqual(await api.getLinkRules(link.id),saved);
  assert.deepEqual(effects(),before);
});

test('public decision cannot use malformed, newly reserved or concurrently changed rule targets',async t=>{
  const {api,binding,request,db}=fixture(t);
  const link=await api.createLink({destinationUrl:defaultUrl},'create');
  await api.replaceLinkRules(link.id,{rules},write(link,'save'));
  const update=db.prepare('UPDATE redirect_rules SET destination_url=? WHERE priority=0');
  const reject=()=>request(link.shortUrl,null,{status:503,headers:ios});
  for (const value of ['https://short.test/mine','javascript:invalid','https://user@destination.test/']) {
    update.run(value);
    await reject();
  }
  update.run(first.destinationUrl);
  const prepare=binding.prepare;
  binding.prepare=sql=>{
    if (sql.includes('AS confirmed')) update.run('https://changed.test/');
    return prepare(sql);
  };
  await reject();
});

test('percent-encoded destinations remain editable and simulatable within the Admin request budget',async t=>{
  const {api,app,effects}=fixture(t);
  const link=await api.createLink({destinationUrl:defaultUrl},'create');
  const rule={...second,destinationUrl:'https://target.test/'+'あ'.repeat(360)};
  const before=effects();
  const oversized=JSON.stringify({rules:Array(6).fill(rule)});
  assert.ok(Buffer.byteLength(oversized)<16384);
  const response=await app.request(hostname+'/links/'+link.id+'/rules',{method:'PUT',headers:{
    authorization:'Bearer synthetic','cf-access-jwt-assertion':assertion,'Content-Type':'application/json',
    'If-Match':link.etag,'Idempotency-Key':'oversized',
  },body:oversized});
  assert.equal(response.status,422);
  assert.deepEqual(effects(),before);
  const saved=await api.replaceLinkRules(link.id,{rules:Array(3).fill(rule)},write(link,'save'));
  const rules=saved.rules.toReversed();
  const next=await api.replaceLinkRules(link.id,{rules},write(saved,'reorder'));
  assert.deepEqual(next.rules,rules);
  assert.deepEqual(await api.evaluateLinkRules(link.id,{rules,context},next.etag),
    {index:0,destinationUrl:new URL(rule.destinationUrl).href});
});
