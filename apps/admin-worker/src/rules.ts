import { evaluateRules, rulesInput, rulesView, simulationInput, simulationResult } from '@shoug-link/admin-contract/rules';
import { linkId } from '@shoug-link/admin-contract/links';
import type { CoreLinks } from '@shoug-link/core-db';
import { NO_RULE_LOOPS, RULES_JSON } from '@shoug-link/core-db/rules';
import type { Context,Hono } from 'hono';
import type { AdminD1,ApiContext,AliasHelpers } from './index.js';

type Variables={Variables:ApiContext};
type Row={actor:string;id:string|null;revision:number;destination:string;rules:string;safe:number};

export function registerRules(app:Hono<Variables>,db:AdminD1,base:string,core:CoreLinks,
                              helpers:AliasHelpers,enabled:boolean) {
  const {principalFilter,problem,readBody,safeHeaders,etag,parseRevision,IDEMPOTENCY_KEY}=helpers;
  const path=base+'/links/:id/rules';
  async function handle(c:Context<Variables>,mode:'read'|'write'|'evaluate') {
    const requestId=c.get('requestId'),owner=c.get('owner');
    const denied=()=>problem(requestId,'forbidden','rules_denied');
    const invalid=()=>problem(requestId,'input','invalid_rules');
    const missing=()=>problem(requestId,'missing','not_found');
    const stale=()=>problem(requestId,'stale','revision_mismatch');
    if (!enabled) return problem(requestId,'unavailable','rules_unavailable');
    const parsedId=linkId.safeParse(c.req.param('id'));
    if (!parsedId.success) return missing();
    const id=parsedId.data;
    if (new URL(c.req.url).search) return problem(requestId,'invalid','unexpected_query');
    const access=`${principalFilter}
      AND EXISTS(SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission='links:read')`;
    const values=[owner.issuer,owner.subject,owner.expiresAtSeconds,mode==='write'?'links:update':'links:read'];
    const current=(hosts:string[])=>db.prepare(`SELECT a.id AS actor,l.id,l.revision,l.destination_url AS destination,
      ${RULES_JSON} AS rules,${NO_RULE_LOOPS} AS safe FROM principals a LEFT JOIN links l ON l.id=? WHERE ${access}`)
      .bind(JSON.stringify(hosts),id,...values).first<Row>();
    const row=await current([]);
    if (!row) return denied();
    if (!row.id) return missing();
    const respond=(revision:number,defaultDestinationUrl:string,rules:unknown)=>{
      const result=rulesView.parse({linkId:id,revision,defaultDestinationUrl,rules});
      return Response.json(result,{headers:{...safeHeaders,ETag:etag(id,revision)}});
    };
    if (mode==='read') return respond(row.revision,row.destination,JSON.parse(row.rules));
    const match=c.req.header('if-match');
    if (match===undefined) return problem(requestId,'precondition','if_match_required');
    const revision=parseRevision(match,id);
    if (revision===null) return stale();
    const body=await readBody(c.req.raw);
    if (mode==='evaluate') {
      const proposed=simulationInput.safeParse(body);
      if (!proposed.success) return invalid();
      const {rules,context}=proposed.data;
      const hosts=[row.destination,...rules.map(r=>r.destinationUrl)].map(url=>new URL(url).hostname.replace(/\.+$/,''));
      const live=await current(hosts);
      if (!live || live.actor!==row.actor) return denied();
      if (live.id!==id || live.revision!==revision || live.destination!==row.destination) return stale();
      if (!live.safe) return invalid();
      const index=evaluateRules(rules,context);
      const destinationUrl=index===null?live.destination:new URL(rules[index]!.destinationUrl).href;
      return Response.json(simulationResult.parse({index,destinationUrl}),{headers:safeHeaders});
    }
    const input=rulesInput.safeParse(body);
    if (!input.success) return invalid();
    const idempotencyKey=c.req.header('idempotency-key')??'';
    if (!IDEMPOTENCY_KEY.test(idempotencyKey)) return problem(requestId,'invalid','idempotency_key_required');
    const receipt=await core.replaceRules({actorId:row.actor,accessOwner:owner,requestId,idempotencyKey},
      id,revision,input.data.rules);
    // Replays must refer to the settings that were committed by this write.
    const saved=await db.prepare(`SELECT snapshot_json FROM link_versions WHERE link_id=? AND version=?
      AND change_type='edit' AND actor_id=? AND EXISTS(SELECT 1 FROM principals a WHERE a.id=? AND ${access})`)
      .bind(id,receipt.revision,row.actor,row.actor,...values).first<{snapshot_json:string}>();
    if (!saved) return denied();
    const snapshot=JSON.parse(saved.snapshot_json);
    return respond(receipt.revision,snapshot.destinationUrl,snapshot.rules);
  }
  app.get(path,c=>handle(c,'read'));
  app.put(path,c=>handle(c,'write'));
  app.post(path+'/evaluate',c=>handle(c,'evaluate'));
}
