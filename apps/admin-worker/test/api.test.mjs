import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { decodeAdminError } from '@shoug-link/admin-contract';
import worker, { createExternalAdminApi, openapi } from '../dist/index.js';

const owner = 'synthetic-owner';
const config = {issuer:'https://synthetic.cloudflareaccess.com', origin:'https://admin.test',audience:'a'.repeat(64),ownerSubject:owner};
const actorId = 'synthetic-principal';
const keyId = 'synthetic-key';
const primary = '00000000-0000-7000-8000-000000000001';
const secondary = '00000000-0000-7000-8000-000000000002';
const keys = await generateKeyPair('RS256', {extractable:true});
const alternate = await generateKeyPair('RS256');
const getKey = createLocalJWKSet({keys:[{...await exportJWK(keys.publicKey),kid:keyId,alg:'RS256',use:'sig'}]});
const signed = ({issuer=config.issuer,audience=config.audience,subject=owner,expires='5m',type='app',key=keys.privateKey}={}) =>
  new SignJWT({type}).setProtectedHeader({alg:'RS256',kid:keyId}).setIssuer(issuer).setAudience(audience)
    .setSubject(subject).setExpirationTime(expires).sign(key);
const assertion = await signed();
const secretFree = {destinationUrl:'https://example.test/a?tag=synthetic-private-value'};
const hostname = `${config.origin}/api/v1`;
const expectedAudit = db => db.prepare('SELECT actor_id,request_id FROM audit_logs ORDER BY id').all().map(x => ({...x}));

function setup(t, opts={}) {
  const db = new DatabaseSync(':memory:',{enableForeignKeyConstraints:true});
  t.after(() => db.close());
  const migrations = new URL('../../../packages/core-db/migrations/',import.meta.url);
  for (const f of readdirSync(migrations).sort()) db.exec(readFileSync(new URL(f,migrations),'utf8'));
  db.prepare(`INSERT INTO domains VALUES (?, 'short.test','active',1,123,123,123),
    (?, 'other-short.test','active',0,123,123,123)`).run(primary,secondary);
  db.prepare(`INSERT INTO principals VALUES (?, 'owner', ?, ?,'Synthetic owner',1,123,NULL)`).run(actorId,config.issuer,owner);
  const grant = db.prepare('INSERT INTO principal_permissions VALUES (?, ?,123)');
  for (const permission of opts.permissions ?? ['links:read','links:create']) grant.run(actorId,permission);
  let batches=0;
  class Stmt {
    constructor(sql, args=[]) {this.sql=sql;this.args=args;}
    bind(...args) {return new Stmt(this.sql,args);}
    async first() {return db.prepare(this.sql).get(...this.args) ?? null;}
  }
  const app = createExternalAdminApi(opts.config ?? config, {
    prepare(sql) {return new Stmt(sql);},
    async batch(statements) {
      batches++;
      opts.beforeBatch?.(db);
      db.exec('BEGIN');
      try {
        const result=statements.map(s=>({success:true,meta:{changes:db.prepare(s.sql).run(...s.args).changes}}));
        db.exec('COMMIT');return result;
      } catch (error) {db.exec('ROLLBACK');throw error;}
    },
  },opts.getKey ?? getKey);
  const auth = (jwt=assertion) => ({authorization:'Bearer synthetic.token', 'cf-access-jwt-assertion':jwt});
  const post = (body=secretFree, headers={}, jwt=assertion, requestUrl=`${hostname}/links`) =>
    app.request(requestUrl,{method:'POST',body:typeof body === 'string' ? body : JSON.stringify(body),headers:{...auth(jwt),
      'Content-Type':'application/json','Idempotency-Key':'create-key-1',...headers}});
  const get = (path, jwt=assertion) => app.request(hostname+path,{headers:auth(jwt)});
  return {db,app,post,get,batches:()=>batches};
}

const effects = db => ['links','public_urls','link_versions','audit_logs','outbox_events','idempotency_keys']
  .map(table=>db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
async function problem(response,status,code) {
  assert.equal(response.status,status);
  assert.equal(response.headers.get('Cache-Control'),'no-store');
  const body=await response.text();
  const result=decodeAdminError(response.status,response.headers.get('content-type'),body);
  assert.equal(result.kind,'problem');
  assert.equal(result.problem.code,code);
  assert.doesNotMatch(body,/synthetic-private-value|synthetic\.token/);
}

test('Worker is closed when not configured, with no key or database call',async()=>{
  const response=await worker.fetch(new Request(`${hostname}/links`),{CORE_DB:{prepare(){assert.fail('DB called');}}});
  await problem(response,503,'access_not_configured');
});

test('Configured Worker requires admission by the expected Access application',async()=>{
  const env={ADMIN_API_ENABLED:'true',ADMIN_ORIGIN:config.origin,ACCESS_ISSUER:config.issuer,
    ACCESS_AUDIENCE:config.audience,ACCESS_OWNER_SUBJECT:owner,CORE_DB:{prepare(){assert.fail('DB called');}}};
  const request=new Request(`${hostname}/links`,{headers:{'cf-access-jwt-assertion':assertion}});
  for (const ctx of [undefined,{access:{aud:'b'.repeat(64)}}]) {
    await problem(await worker.fetch(request,env,ctx),401,'access_required');
  }
});

test('Hono + signed assertion + real SQLite create, read and immutable replay',async t=>{
  const {db,post,get}=setup(t);
  const [first,replay]=await Promise.all([post(),post()]);
  assert.equal(first.status,201);assert.equal(replay.status,201);
  const body=await first.json();
  assert.equal(body.status,'active');assert.equal(body.destinationUrl,secretFree.destinationUrl);
  assert.match(body.shortUrl,/^https:\/\/short\.test\/[a-z0-9]{6}$/);
  assert.deepEqual(await replay.json(),body);
  assert.equal(first.headers.get('ETag'),replay.headers.get('ETag'));
  assert.equal(first.headers.get('Location'),`/api/v1/links/${body.id}`);
  assert.deepEqual(effects(db),[1,1,1,1,1,1]);
  const audit=expectedAudit(db);
  assert.equal(audit[0].actor_id,actorId);assert.match(audit[0].request_id,/^[a-f0-9-]{36}$/);
  assert.doesNotMatch(db.prepare('SELECT response_json FROM idempotency_keys').get().response_json,/synthetic-private-value/);
  const read=await get(`/links/${body.id}`);
  assert.equal(read.status,200);assert.equal(read.headers.get('ETag'),first.headers.get('ETag'));
  assert.deepEqual(await read.json(),body);
  db.exec("UPDATE domains SET is_default=0 WHERE is_default=1");
  db.prepare('UPDATE domains SET is_default=1 WHERE id=?').run(secondary);
  assert.deepEqual(await (await post()).json(),body);
  await problem(await post({destinationUrl:'https://example.test/different'}),409,'idempotency_conflict');
  await problem(await get(`/links/${secondary}`),404,'not_found');
  assert.deepEqual(effects(db),[1,1,1,1,1,1]);
});

test('JWT verification requires exact audience, issuer, expiry, assertion type, and signing key',async t=>{
  const {db,post}=setup(t);
  for (const claims of [{audience:'b'.repeat(64)},{audience:[config.audience,'b'.repeat(64)]},
    {issuer:'https://other-synthetic.cloudflareaccess.com'},{expires:1},{type:'org'},{key:alternate.privateKey}]) {
    await problem(await post(secretFree,{},await signed(claims)),401,'access_required');
  }
  await problem(await post(secretFree,{},await signed({subject:'not-an-owner'})),401,'access_required');
  assert.deepEqual(effects(db),[0,0,0,0,0,0]);
});

test('A second owner row and grants cannot extend the fixed Access subject',async t=>{
  const {db,post,get,batches}=setup(t);
  const first=await post();assert.equal(first.status,201);
  const {id}=await first.json();
  const secondSubject='synthetic-second-owner';
  db.prepare(`INSERT INTO principals VALUES ('second-principal','owner',?,?,'Second',1,123,NULL)`)
    .run(config.issuer,secondSubject);
  db.exec(`INSERT INTO principal_permissions VALUES ('second-principal','links:read',123),
    ('second-principal','links:create',123)`);
  const secondJwt=await signed({subject:secondSubject});
  await problem(await post(secretFree,{},secondJwt),401,'access_required');
  await problem(await get(`/links/${id}`,secondJwt),401,'access_required');
  assert.equal(batches(),1);assert.deepEqual(effects(db),[1,1,1,1,1,1]);
});

test('Unverified request authority and cross-origin credentials do not reach the write path',async t=>{
  const {app,db,post,batches}=setup(t);
  await problem(await app.request(`${hostname}/links`,{method:'POST',headers:{'x-actor-id':actorId}}),401,'access_required');
  await problem(await post(secretFree,{cookie:'CF_Authorization=synthetic'}),403,'external_client_only');
  await problem(await post(secretFree,{origin:'https://other.test'}),403,'external_client_only');
  await problem(await post(secretFree,{authorization:'not-bearer'}),401,'access_required');
  await problem(await post(secretFree,{},assertion,'https://other.test/api/v1/links'),404,'not_found');
  assert.equal(batches(),0);assert.deepEqual(effects(db),[0,0,0,0,0,0]);
});

test('Read and create require distinct grants and disabling a principal blocks replay',async t=>{
  const {db,post,get}=setup(t,{permissions:['links:create']});
  const original=await post();assert.equal(original.status,201);
  const {id}=await original.json();
  await problem(await get(`/links/${id}`),403,'links_read_denied');
  db.prepare('INSERT INTO principal_permissions VALUES (?, ?,123)').run(actorId,'links:read');
  assert.equal((await get(`/links/${id}`)).status,200);
  db.prepare('UPDATE principals SET enabled=0 WHERE id=?').run(actorId);
  await problem(await post(),403,'links_create_denied');
  await problem(await get(`/links/${id}`),403,'links_read_denied');
  assert.deepEqual(effects(db),[1,1,1,1,1,1]);
});

test('Withdrawal of a grant between HTTP admission and transaction causes no writes',async t=>{
  const {db,post}=setup(t,{beforeBatch:db=>db.exec("DELETE FROM principal_permissions WHERE permission='links:create'")});
  await problem(await post(),403,'links_create_denied');
  assert.deepEqual(effects(db),[0,0,0,0,0,0]);
});

test('Size, media type, malformed JSON, URL and key validation are covered by route',async t=>{
  const {db,post,batches}=setup(t);
  await problem(await post(secretFree,{'Idempotency-Key':''}),400,'idempotency_key_required');
  await problem(await post(secretFree,{'Content-Type':'text/plain'}),415,'json_required');
  await problem(await post('{'+' '.repeat(16_384)),413,'body_too_large');
  await problem(await post('{'),400,'malformed_json');
  await problem(await post({...secretFree,actorId}),422,'invalid_link');
  await problem(await post({destinationUrl:'https://short.test/no-loop'}),422,'invalid_link');
  assert.equal(batches(),0);assert.deepEqual(effects(db),[0,0,0,0,0,0]);
});

test('Structured provider and transaction failures do not expose raw exceptions',async t=>{
  const unavailable=setup(t,{getKey:()=>{throw new Error('synthetic-private-value');}});
  await problem(await unavailable.post(),503,'access_verification_unavailable');
  const {db,post}=setup(t);
  db.exec("CREATE TRIGGER fixture_abort BEFORE INSERT ON outbox_events BEGIN SELECT RAISE(ABORT,'synthetic-private-value'); END;");
  await problem(await post(),500,'unexpected_failure');
  assert.deepEqual(effects(db),[0,0,0,0,0,0]);
});

test('OpenAPI describes only the two implemented routes and shares the request schema',()=>{
  assert.equal(openapi.openapi,'3.1.0');
  assert.deepEqual(Object.keys(openapi.paths),['/links','/links/{id}']);
  const operation=openapi.paths['/links'].post;
  assert.deepEqual(operation.requestBody.content['application/json'].schema.required,['destinationUrl']);
  assert.equal(operation.responses['201'].headers.Location.schema.type,'string');
});
