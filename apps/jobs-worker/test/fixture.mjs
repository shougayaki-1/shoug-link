import {readFileSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {CoreLinks} from '@shoug-link/core-db';

const directory=new URL('../../../packages/core-db/migrations/',import.meta.url);
export function fixture(t) {
  const sql=new DatabaseSync(':memory:',{enableForeignKeyConstraints:true});
  t.after(()=>sql.close());
  for (const name of readdirSync(directory).sort()) sql.exec(readFileSync(new URL(name,directory),'utf8'));
  sql.exec(`INSERT INTO domains VALUES ('domain','short.test','active',1,123,123,123);
    INSERT INTO principals VALUES ('actor','owner','issuer','subject','fixture',1,123,NULL);
    INSERT INTO principal_permissions VALUES ('actor','links:update',123),('actor','links:read',123)`);
  class Statement {
    constructor(text,values=[]) {this.text=text;this.values=values;}
    bind(...values) {return new Statement(this.text,values);}
    async first() {return sql.prepare(this.text).get(...this.values)??null;}
  }
  const db={
    prepare(text){return new Statement(text);},
    async batch(statements) {
      sql.exec('BEGIN');
      try {
        const result=statements.map(s=>({success:true,meta:{changes:sql.prepare(s.text).run(...s.values).changes}}));
        sql.exec('COMMIT');
        return result;
      } catch (error) {sql.exec('ROLLBACK');throw error;}
    },
  };
  const core=new CoreLinks(db);
  const scope=()=>({actorId:'actor',idempotencyKey:crypto.randomUUID()});
  const create=(data={})=>core.create(scope(),{destinationUrl:'https://catalog.example.org/item?synthetic=hidden',...data});
  const edit=(link,data)=>core.edit({...scope(),accessOwner:{
    issuer:'issuer',subject:'subject',expiresAtSeconds:Math.floor(Date.now()/1000)+600,
  }},link.id,link.revision,data);
  const notices=[];
  const queue={async send(notice){notices.push(notice);}};
  const current=id=>sql.prepare('SELECT * FROM jobs WHERE id=?').get(id);
  return {db,sql,core,create,edit,scope,notices,queue,current};
}

export function message(body) {
  const events=[];
  return {body,events,ack:()=>events.push('ack'),retry:({delaySeconds})=>events.push(delaySeconds)};
}
export const capture=(...responses)=>({protectedHosts:['short.test','admin.example.org'],responses});
export const html=(body,headers={})=>new Response(body,{headers:{'Content-Type':'text/html; charset=UTF-8',...headers}});

// Node has no Workers HTMLRewriter. Exercise its event callbacks independently
// of parsing. The opt-in local workerd test feeds actual HTML to the real parser.
export function parserEvents(t,fields=[]) {
  const old=globalThis.HTMLRewriter;
  globalThis.HTMLRewriter=class {
    handlers=new Map();
    on(selector,handler) {this.handlers.set(selector,handler);return this;}
    transform(response) {
      return {arrayBuffer:async()=>{
        const raw=await response.text();
        this.handlers.get('head > title').text({text:raw.slice(0,3)});
        this.handlers.get('head > title').text({text:raw.slice(3)});
        for (const row of fields) this.handlers.get('head > meta').element({getAttribute:key=>row[key]??null});
      }};
    }
  };
  t.after(()=>{if (old===undefined) delete globalThis.HTMLRewriter;else globalThis.HTMLRewriter=old;});
}
