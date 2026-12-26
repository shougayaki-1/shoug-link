import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createExternalAdminApi } from '../dist/index.js';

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
    async first() {const value=db.prepare(this.sql).get(...this.args)??null;await opts.afterFirst?.(this.sql,value);return value;}
    async all() {await opts.beforeList?.(db);const results=db.prepare(this.sql).all(...this.args);await opts.afterList?.(results);return {success:true,results};}
  }
  const binding = {
    prepare(sql) {return new Stmt(sql);},
    async batch(statements) {
      batches++;
      if(opts.beforeBatch)await opts.beforeBatch(db);
      db.exec('BEGIN');
      try {
        const result=[];
        for(const s of statements){if(opts.beforeStatement)await opts.beforeStatement(s.sql);result.push({success:true,meta:{changes:db.prepare(s.sql).run(...s.args).changes}});}
        db.exec('COMMIT');return result;
      } catch (error) {db.exec('ROLLBACK');throw error;}
    },
  };
  const app = createExternalAdminApi({...opts.config??config,rulesEnabled:opts.rulesEnabled},binding,opts.getKey ?? getKey);
  const auth = (jwt=assertion) => ({authorization:'Bearer synthetic.token', 'cf-access-jwt-assertion':jwt});
  const post = (body=secretFree, headers={}, jwt=assertion, requestUrl=`${hostname}/links`) =>
    app.request(requestUrl,{method:'POST',body:typeof body === 'string' ? body : JSON.stringify(body),headers:{...auth(jwt),
      'Content-Type':'application/json','Idempotency-Key':'create-key-1',...headers}});
  const get = (path, jwt=assertion) => app.request(hostname+path,{headers:auth(jwt)});
  const patch=(id,body,headers={},jwt=assertion)=>app.request(`${hostname}/links/${id}`,{method:'PATCH',
    body:JSON.stringify(body),headers:{...auth(jwt),'Content-Type':'application/json','Idempotency-Key':'edit-key-1',...headers}});
  const changeState=(id,op,headers={},jwt=assertion,extra={})=>app.request(`${hostname}/links/${id}${op==='restore'?'/restore':''}${extra.query??''}`,{method:op==='delete'?'DELETE':'POST',
    headers:{...auth(jwt),'Idempotency-Key':`${op}-key-1`,...headers},...(extra.body===undefined?{}:{body:extra.body})});
  return {binding,db,app,post,get,patch,changeState,batches:()=>batches};
}

export { owner, config, actorId, primary, secondary, alternate, getKey, signed, assertion, secretFree, hostname, setup };
