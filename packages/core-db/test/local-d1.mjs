// Manually run only with an independently verified, existing, isolated Miniflare.
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { CoreLinks } from '../dist/index.js';

const entry = process.argv[2];
if (!entry?.startsWith('/')) throw new Error('Pass the absolute path to the already installed Miniflare entry');
const { Miniflare } = await import(pathToFileURL(entry));
const mf = new Miniflare({
  modules:true,host:'127.0.0.1',port:0,cf:false,d1Persist:false,compatibilityDate:'2026-02-05',
  d1Databases:{ DB:'00000000-0000-4000-8000-000000000001' },
  script:'export default {fetch() {return new Response(null,{status:404});}}',
});
try {
  const db = await mf.getD1Database('DB');
  const s = (sql, ...args) => db.prepare(sql).bind(...args);
  const migrations = new URL('../migrations/',import.meta.url);
  for (const file of (await readdir(migrations)).sort()) {
    const sql = (await readFile(new URL(file,migrations),'utf8')).replace(/^--.*$/gm,'').trim();
    await db.batch(sql.split(/\n(?=CREATE |ALTER TABLE )/).map(q=>s(q)));
  }
  await db.batch([
    s("INSERT INTO domains VALUES ('d1','short.test','active',1,123,123,123)"),
    s("INSERT INTO principals VALUES ('fake-owner','owner',NULL,NULL,'Fixture',1,123,NULL)"),
  ]);
  const repo=new CoreLinks(db);
  const a=idempotencyKey=>({actorId:'fake-owner',idempotencyKey});
  const input={domainId:'d1',destinationUrl:'https://target.test',slug:'sample'};
  const [x,y]=await Promise.all([repo.create(a('create'),input),repo.create(a('create'),input)]);
  assert.deepEqual(x,y);
  const del=await repo.transition(a('delete'),'delete',x.id,1);
  assert.equal(del.revision,2);
  await assert.rejects(repo.create(a('reserve'),input),{code:'slug-taken'});
  await assert.rejects(repo.transition(a('stale'),'restore',x.id,1),{code:'stale'});
  const resume=await repo.transition(a('restore'),'restore',x.id,2);
  assert.equal(resume.publicUrlId,x.publicUrlId);
  assert.equal(resume.revision,3);
  const counts=await s('SELECT (SELECT count(*) FROM links) AS links, (SELECT count(*) FROM public_urls) AS reservations, (SELECT count(*) FROM link_versions) AS history, (SELECT count(*) FROM audit_logs) AS audit, (SELECT count(*) FROM outbox_events) AS events, (SELECT count(*) FROM idempotency_keys) AS ids').first();
  assert.deepEqual(counts,{links:1,reservations:1,history:3,audit:3,events:3,ids:3});
  const folderId='00000000-0000-7000-8000-000000000001';
  const tagId='00000000-0000-7000-8000-000000000002';
  const accessOwner={issuer:'https://synthetic.test',subject:'test',expiresAtSeconds:Math.floor(Date.now()/1000)+300};
  const scope=idempotencyKey=>({...a(idempotencyKey),accessOwner});
  await db.batch([
    s("UPDATE principals SET external_issuer=?,external_subject=? WHERE id='fake-owner'",accessOwner.issuer,accessOwner.subject),
    s("INSERT INTO principal_permissions VALUES ('fake-owner','links:read',123),('fake-owner','links:update',123)"),
    s("INSERT INTO folders VALUES (?,NULL,'Example','example',0,123,123)",folderId),
    s("INSERT INTO tags VALUES (?,'Tag','tag',NULL,123)",tagId),
  ]);
  const assign=()=>repo.edit(scope('assign'),x.id,3,{folderId,tagIds:[tagId]});
  const [left,right]=await Promise.all([assign(),assign()]);
  assert.deepEqual(left,right);
  assert.equal(left.revision,4);
  await assert.rejects(repo.replaceTags(scope('bad-tag'),x.id,4,[folderId]),{code:'invalid-classification'});
  const saved=await s('SELECT snapshot_json FROM link_versions WHERE link_id=? AND version=4',x.id).first();
  assert.deepEqual(JSON.parse(saved.snapshot_json).tagIds,[tagId]);
  assert.equal((await s('SELECT tag_id FROM link_tags WHERE link_id=?',x.id).first()).tag_id,tagId);
  await repo.replaceTags(scope('clear'),x.id,4,[]);
  assert.equal(await s('SELECT 1 FROM link_tags WHERE link_id=?',x.id).first(),null);
  assert.equal((await s('SELECT folder_id FROM links WHERE id=?',x.id).first()).folder_id,folderId);
  await db.batch([
    s("INSERT INTO domains VALUES (?,'other.test','active',0,123,123,123)",folderId),
    s("INSERT INTO principal_permissions VALUES ('fake-owner','links:create',123),('fake-owner','links:delete',123)"),
  ]);
  const makeAlias=()=>repo.changeAlias(scope('alias'),x.id,5,{action:'create',domainId:folderId,slug:'Sample'});
  const [alias,repeat]=await Promise.all([makeAlias(),makeAlias()]);
  assert.deepEqual(alias,repeat);
  const disabled=await repo.changeAlias(scope('disable'),x.id,6,{action:'edit',aliasId:alias.publicUrlId,enabled:false});
  assert.equal(disabled.enabled,false);
  const retired=await repo.changeAlias(scope('retire'),x.id,7,{action:'delete',aliasId:alias.publicUrlId});
  assert.equal(retired.revision,8);
  await assert.rejects(repo.changeAlias(scope('blocked'),x.id,8,{action:'create',domainId:folderId,slug:'sample'}),{code:'slug-taken'});
  const rows=await s('SELECT version,snapshot_json FROM link_versions WHERE link_id=? ORDER BY version DESC LIMIT 3',x.id).all();
  assert.deepEqual(rows.results.map(row=>JSON.parse(row.snapshot_json).aliases.map(a=>a.enabled)),[[],[0],[1]]);
  assert.equal((await s('SELECT revision FROM links WHERE id=?',x.id).first()).revision,8);
  await s("INSERT INTO principal_permissions VALUES ('fake-owner','folders:update',123),('fake-owner','folders:delete',123),('fake-owner','tags:delete',123)").run();
  const folder=await repo.getClassification(scope('read-folder'),'folders',folderId);
  const rename=()=>repo.changeClassification(scope('rename'),folderId,folder.etag,{resource:'folders',patch:{name:'Renamed'}});
  assert.deepEqual(await Promise.all([rename(),rename()]),[{id:folderId},{id:folderId}]);
  const current=await repo.getClassification(scope('read-folder'),'folders',folderId);
  assert.equal(current.item.name,'Renamed');
  await assert.rejects(repo.changeClassification(scope('remove-folder'),folderId,current.etag,{resource:'folders',patch:null}),{code:'classification-in-use'});
  const tag=await repo.getClassification(scope('read-tag'),'tags',tagId);
  const remove=()=>repo.changeClassification(scope('remove-tag'),tagId,tag.etag,{resource:'tags',patch:null});
  await remove();
  assert.deepEqual(await remove(),{id:tagId});
  assert.equal((await s("SELECT COUNT(*) n FROM audit_logs WHERE action IN ('folder.update','folder.delete','tag.delete')").first()).n,2);
  const once = { maxCount: 1, requiresConfirmation: true };
  const limited = await repo.create(scope('protected'), { ...input, slug: 'once', usageLimit: once });
  const set = { action: 'put', limit: once };
  await s('UPDATE link_usage_limits SET used_count=1 WHERE link_id=?', limited.id).run();
  const removeLimit = () => repo.changeUsageLimit(scope('remove'), limited.id, 1, { action: 'delete' });
  const [released, again] = await Promise.all([removeLimit(), removeLimit()]);
  assert.deepEqual(released, again);
  assert.equal((await s('SELECT retained_usage_count FROM links WHERE id=?', limited.id).first()).retained_usage_count, 1);
  await assert.rejects(repo.changeUsageLimit(scope('lower'), limited.id, 2, set), { code: 'usage-exhausted' });
  const reapplied = await repo.changeUsageLimit(scope('restore-limit'), limited.id, 2, { ...set, confirmExhausted: true });
  assert.equal(reapplied.revision, 3);
  const usage = async () => (await s('SELECT used_count FROM link_usage_limits WHERE link_id=?', limited.id).first()).used_count;
  assert.equal(await usage(), 1);
  const reset = { action: 'reset', confirmReset: true, expectedUsedCount: 1 };
  await assert.rejects(repo.changeUsageLimit(scope('stale-count'), limited.id, 3, { ...reset, expectedUsedCount: 0 }),
    { code: 'usage-changed' });
  const receipt = await repo.changeUsageLimit(scope('reset'), limited.id, 3, reset);
  assert.equal(receipt.revision, 4);
  assert.equal(await usage(), 0);
  assert.deepEqual(JSON.parse((await s('SELECT snapshot_json FROM link_versions WHERE link_id=? AND version=4', limited.id).first())
    .snapshot_json).usageLimit, once);
  const rule={enabled:true,name:'日本語',conditions:{version:1,operator:'AND',conditions:[
    {field:'language',operator:'in',value:['ja','ko']},
    {operator:'OR',conditions:[{field:'device.os',operator:'equals',value:'ios'}]},
  ]},destinationUrl:'https://destination.test/記事'};
  const setRules=()=>repo.replaceRules(scope('rules'),x.id,8,[rule,{...rule,name:'無効',enabled:false}]);
  const [one,two]=await Promise.all([setRules(),setRules()]);
  assert.deepEqual(one,two);
  assert.equal(one.revision,9);
  await assert.rejects(repo.changeUsageLimit(scope('limit-on-rules'),x.id,9,set),{code:'rules-restricted'});
  await assert.rejects(repo.replaceRules(scope('rules-on-limit'),limited.id,4,[rule]),{code:'rules-restricted'});
  assert.equal(await usage(),0);
  const snapshot=async version=>JSON.parse((await s('SELECT snapshot_json FROM link_versions WHERE link_id=? AND version=?',x.id,version).first()).snapshot_json);
  const stored=(await snapshot(9)).rules;
  assert.deepEqual(stored.map(({id,...rest})=>rest),[rule,{...rule,name:'無効',enabled:false}]
    .map(r=>({...r,destinationUrl:new URL(r.destinationUrl).href})));
  await assert.rejects(repo.replaceRules(scope('loop'),x.id,9,[{...rule,destinationUrl:'https://other.test/'}]),{code:'invalid-input'});
  await repo.replaceRules(scope('order'),x.id,9,stored.toReversed());
  assert.deepEqual((await snapshot(10)).rules,stored.toReversed());
  await repo.replaceRules(scope('remove-rules'),x.id,10,[]);
  assert.deepEqual((await snapshot(11)).rules,[]);
  assert.equal((await s('SELECT count(*) n FROM redirect_rules').first()).n,0);
  const enrollment = { password: crypto.randomUUID(), intentSecret: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex') };
  // Catalog deletion above must remain effective even when protection is
  // requested in the same batch. Use a fresh live tag for the success path.
  const enrollWithTag = id => repo.create(scope('create-locked'),
    { ...input, slug: 'locked', usageLimit: once, folderId, tagIds: [id] }, enrollment);
  await assert.rejects(enrollWithTag(tagId), { code: 'forbidden' });
  await s("INSERT INTO principal_permissions VALUES ('fake-owner','links:password',123),('fake-owner','tags:create',123)").run();
  await assert.rejects(enrollWithTag(tagId), { code: 'invalid-classification' });
  assert.equal(await s("SELECT id FROM public_urls WHERE normalized_slug='locked'").first(), null);
  const {id:activeTag}=await repo.createClassification(scope('new-tag'),{resource:'tags',name:'Active tag'});
  const enroll=()=>enrollWithTag(activeTag);
  const locked = await enroll();
  assert.deepEqual(await enroll(), locked);
  const inspect = () => s(`SELECT l.revision,c.credential_revision,u.used_count,t.tag_id FROM links l
    JOIN link_usage_limits u ON u.link_id=l.id JOIN link_tags t ON t.link_id=l.id
    LEFT JOIN link_credentials c ON c.link_id=l.id WHERE l.id=?`, locked.id).first();
  assert.deepEqual(await inspect(), { revision: 1, credential_revision: 1, used_count: 0, tag_id: activeTag });
  const replacement = { ...enrollment, password: crypto.randomUUID() };
  const rotate = () => repo.changePassword(scope('rotate'), locked.id, 1, replacement);
  const [rotated, replay] = await Promise.all([rotate(), rotate()]);
  assert.deepEqual(rotated, replay);
  assert.deepEqual(await inspect(), { revision: 2, credential_revision: 2, used_count: 0, tag_id: activeTag });
  await assert.rejects(repo.changePassword(scope('rotate'), locked.id, 1, enrollment), { code: 'idempotency-conflict' });
  await assert.rejects(repo.duplicate(scope('copy'), locked.id, 2), { code: 'password-restricted' });
  await s('CREATE TRIGGER suppress_password_delete BEFORE DELETE ON link_credentials BEGIN SELECT RAISE(IGNORE); END').run();
  await assert.rejects(repo.changePassword(scope('release'), locked.id, 2, null));
  assert.equal((await inspect()).credential_revision, 2);
  await s('DROP TRIGGER suppress_password_delete').run();
  const release = await repo.changePassword(scope('release'), locked.id, 2, null);
  assert.equal(release.passwordProtected, false);
  assert.deepEqual(await inspect(), { revision: 3, credential_revision: null, used_count: 0, tag_id: activeTag });
  console.log(JSON.stringify({scope:'local Miniflare D1',results:['idempotent creation','tombstone uniqueness','stale transitions','same reservation restored','atomic version/audit/outbox counts','classification replay and tag replacement','alias replay, status and tombstone','guarded catalog update and delete','rule replay, ordering, loop guard and removal','atomic create, usage retention, reset and replay','protected enrollment, rotation, replay, rollback and removal']}));
} finally { await mf.dispose(); }
