import { createVerifier } from './password.js';
import { passwordIntent, PASSWORD_PERMISSION, PASSWORD_PERMITTED, PASSWORD_ANCHOR, SET_PASSWORD, REMOVE_PASSWORD,
  type Enrollment, type PasswordIntent } from './password-admin.js';
import { SNAPSHOT_USAGE, USAGE_ANCHOR, USAGE_PERMITTED, usageChanges, usagePermissions, validUsageLimit,
  type UsageChange, type UsageLimit } from './usage.js';
export type { UsageChange, UsageLimit } from './usage.js';
import {rulesInput,savedRules,type DraftRule} from '@shoug-link/admin-contract/rules';
import {RULES_JSON,NO_RULE_LOOPS,NO_REDIRECT_RULES,type RuleWrite} from './rules.js';
import { aliasPermissions, isPublicHostname, MAX_ALIASES, SNAPSHOT_ALIASES, type AliasChange } from './aliases.js';
export type { AliasChange } from './aliases.js';

import {catalogAccess, catalogTag, validParent, type CatalogItem, type CatalogRequest} from './catalog.js';
import {pendingChange} from '@shoug-link/admin-contract/mcp-approval';
type Value = string | number | null;
export interface Statement {
  bind(...values: Value[]): Statement;
  first<T>(): Promise<T | null>;
}
export interface CoreD1 {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<Array<{success: boolean; meta: {changes: number}}>>;
}
import {accessOwnerCurrent, type AccessOwner} from '@shoug-link/access/owner';
export {accessOwnerCurrent, type AccessOwner};
const requireCurrentOwner = (owner: AccessOwner) => {if(!accessOwnerCurrent(owner))throw new CoreError('auth-expired');};
// Integer JWT NumericDate and SQLite's statement clock use the same unit.
const CURRENT_DB_EXPIRY = "CAST(strftime('%s','now') AS INTEGER) < ?";
export type Scope = { actorId: string; idempotencyKey: string; requestId?: string };
// Only the authenticated Web approval handler supplies this private context.
// The public API request schema and MCP invocation cannot supply it.
export type ApprovalContext={id:string;resource:string;payload:string};
export type AdminCreateScope = Scope & { accessOwner: AccessOwner; approval?:ApprovalContext };
type Assignment = {folderId?:string|null; tagIds?:string[]};
export type EditLink = Assignment & { startsAt?:string|null; expiresAt?:string|null; isFavorite?: boolean; destinationUrl?: string; title?: string; description?: string | null; status?: 'active' | 'paused' };
export type CreateLink = Assignment & { usageLimit?: UsageLimit; domainId?: string; destinationUrl: string; slug?: string; title?: string; description?: string };
type LinkResult = { id: string; publicUrlId: string; domainId: string; slug: string; revision: number; status: 'active' | 'paused' | 'deleted'; updatedAt: number; domainHostname?: string };
type PasswordResult = LinkResult & { passwordProtected: boolean };
type UsageResult = LinkResult & { usageLimit: UsageLimit | null };
type AliasResult = LinkResult & {domainHostname:string;createdAt:number;enabled:boolean;deletedAt:number|null};
type Failure = 'rules-restricted' | 'password-restricted' | 'classification-in-use' | 'usage-restricted' | 'usage-exhausted' | 'usage-changed' | 'alias-limit' | 'classification-taken' | 'invalid-classification' | 'invalid-input' | 'not-found' | 'ineligible' | 'slug-taken' | 'slug-exhausted' | 'stale' | 'idempotency-conflict' | 'forbidden' | 'not-editable' | 'auth-expired';
export class CoreError extends Error {
  constructor(readonly code: Failure) { super(code); }
}
const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
const DAY_MS = 86_400_000;
const adminPermissions:Readonly<Record<string,string>>={
  ...aliasPermissions,
  ...usagePermissions,
  'admin-v1-set-rules':'links:update',
  'admin-v1-password-put':'links:update','admin-v1-password-delete':'links:update',
  'admin-v1-set-tags':'links:update',
  'admin-v1-folder-update':'folders:update','admin-v1-folder-delete':'folders:delete',
  'admin-v1-tag-update':'tags:update','admin-v1-tag-delete':'tags:delete',
  'admin-v1-folder-create':'folders:create','admin-v1-tag-create':'tags:create',
  'admin-v1-duplicate':'links:create','admin-v1-version':'links:restore','admin-v1-create':'links:create','admin-v1-edit':'links:update','admin-v1-delete':'links:delete','admin-v1-restore':'links:restore',
};

// Shared by offline capture staging, claim, commit and manual admission.
// "l" is the current link. Do not infer protection from counters or a UI flag.
export const NO_CAPTURE_RESTRICTIONS=`NOT EXISTS (SELECT 1 FROM link_usage_limits u WHERE u.link_id=l.id)
  AND NOT EXISTS (SELECT 1 FROM link_credentials c WHERE c.link_id=l.id)`;

export function uuidV7(now: number) {
  const b = crypto.getRandomValues(new Uint8Array(16));
  let stamp = BigInt(now);
  for (let i = 5; i >= 0; i--) { b[i] = Number(stamp & 255n); stamp >>= 8n; }
  b[6] = ((b[6] ?? 0) & 15) | 0x70;
  b[8] = ((b[8] ?? 0) & 63) | 0x80;
  const s = Array.from(b, n => n.toString(16).padStart(2, '0')).join('');
  return [s.slice(0,8),s.slice(8,12),s.slice(12,16),s.slice(16,20),s.slice(20)].join('-');
}
function randomSlug() {
  let slug = '';
  while (slug.length < 6) {
    for (const byte of crypto.getRandomValues(new Uint8Array(12))) {
      if (byte < 252) slug += ALPHABET.charAt(byte % ALPHABET.length);
      if (slug.length === 6) return slug;
    }
  }
  return slug;
}
function normalizeSlug(value: string) {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(value)) throw new CoreError('invalid-input');
  return value.toLowerCase();
}
export function normalizeDestination(value: string) {
  // URL serializes raw backslashes differently in paths and in queries/fragments.
  // Match the public redirect and Web form before writing a reservation.
  if (value.length > 4096 || /[\u0000-\u001f\u007f\\]/.test(value)) throw new CoreError('invalid-input');
  let url: URL;
  try { url = new URL(value); } catch { throw new CoreError('invalid-input'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      url.href.length > 4096) throw new CoreError('invalid-input');
  return url.href;
}

const RESOURCE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function assignmentValues({folderId,tagIds}:Assignment) {
  if (folderId!=null && (typeof folderId!=='string' || !RESOURCE_ID.test(folderId))) {
    throw new CoreError('invalid-classification');
  }
  if (tagIds!==undefined && (!Array.isArray(tagIds) || tagIds.length>50 ||
      new Set(tagIds).size!==tagIds.length || tagIds.some(id=>typeof id!=='string'||!RESOURCE_ID.test(id)))) {
    throw new CoreError('invalid-classification');
  }
  // NULL means omitted. An explicit empty array replaces the current set.
  const tags=tagIds===undefined ? null : JSON.stringify([...tagIds].sort());
  return {folderId,tags,guard:[folderId??null,folderId??null,tags]};
}
const VALID_ASSIGNMENT = `(? IS NULL OR EXISTS (SELECT 1 FROM folders WHERE id=?))
  AND NOT EXISTS (SELECT 1 FROM json_each(?) wanted WHERE NOT EXISTS (SELECT 1 FROM tags t WHERE t.id=wanted.value))`;
const CURRENT_TAGS = `(SELECT json_group_array(tag_id) FROM
  (SELECT tag_id FROM link_tags WHERE link_id=l.id ORDER BY tag_id))`;
const SNAPSHOT = `json_object('destinationUrl',l.destination_url,'title',l.title,'description',l.description,'status',l.status,
 'redirectStatus',l.redirect_status,'isFavorite',l.is_favorite,'startsAt',l.starts_at,'expiresAt',l.expires_at,
 'fallbackUrl',l.fallback_url,'queryPolicy',l.query_policy,'domainId',p.domain_id,'slug',p.normalized_slug,
 'primaryEnabled',p.enabled,'usageLimit',json(${SNAPSHOT_USAGE}),'rules',json(COALESCE(?,${RULES_JSON})),'aliases',json(${SNAPSHOT_ALIASES}),'folderId',l.folder_id,'tagIds',json(COALESCE(?,${CURRENT_TAGS})))`;

function timestamp(value:string|null|undefined) {
  if (value==null) return value;
  const ms=Date.parse(value);
  if (!Number.isSafeInteger(ms)||ms<0||new Date(ms).toISOString()!==value) throw new CoreError('invalid-input');
  return ms;
}

export class CoreLinks {
  constructor(private readonly db: CoreD1) {}
  private s(sql: string, ...args: Value[]) { return this.db.prepare(sql).bind(...args); }
  private first<T>(sql: string, ...args: Value[]) { return this.s(sql, ...args).first<T>(); }

  private async replay<T = LinkResult>(scope: Scope | AdminCreateScope, operation: string, hash: string, now: number, needsRead=false, intent?: PasswordIntent | null) {
    const proof = 'accessOwner' in scope ? scope.accessOwner : undefined;
    const permission=adminPermissions[operation];
    if(proof){requireCurrentOwner(proof);if(!permission)throw new CoreError('forbidden');}
    const accessCondition = proof ? `AND a.type='owner' AND a.external_issuer=? AND a.external_subject=? AND ${CURRENT_DB_EXPIRY}
      AND EXISTS (SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission=?)
      ${intent || operation.startsWith('admin-v1-password-') ? PASSWORD_PERMISSION : ''}
      ${operation.startsWith('admin-v1-alias-') ? "AND EXISTS (SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission='links:update')" : ''}
      ${needsRead || operation !== 'admin-v1-create' ? "AND EXISTS (SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission='links:read')" : ''}` : '';
    const previous = await this.first<{request_hash: string; response_json: string}>(`SELECT i.request_hash,i.response_json FROM idempotency_keys i
      JOIN principals a ON a.id=i.principal_id AND a.enabled=1
      WHERE principal_id=? AND operation=? AND key=? AND expires_at>? ${accessCondition}`,
    scope.actorId, operation, scope.idempotencyKey, now, ...(proof ? [proof.issuer,proof.subject,proof.expiresAtSeconds,permission!] : []));
    if(proof)requireCurrentOwner(proof);
    if (!previous) return null;
    if (intent ? !await intent.matches(previous.request_hash) : previous.request_hash !== hash) {
      throw new CoreError('idempotency-conflict');
    }
    if(proof)requireCurrentOwner(proof);
    return JSON.parse(previous.response_json) as T;
  }
  private async digest(scope: Scope, value: unknown) {
    if (!/^[!-~]{1,128}$/.test(scope.idempotencyKey)) throw new CoreError('invalid-input');
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
    return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
  }
  private guardKey(scope: Scope, operation: string, now: number) {
    return this.s('DELETE FROM idempotency_keys WHERE principal_id=? AND operation=? AND key=? AND expires_at<=?',
      scope.actorId, operation, scope.idempotencyKey, now);
  }
  private approvalGuard(scope:AdminCreateScope,kind:'edit'|'status'|'trash'|'restore',id:string,revision:number) {
    const a=scope.approval;
    if(!a)return {condition:'',args:[] as Value[]};
    if(!RESOURCE_ID.test(a.id)||scope.idempotencyKey!=='mcp-approval/'+a.id)throw new CoreError('invalid-input');
    // Exact proposal, principal and expiry are checked in the same D1 CAS as
    // the actual link mutation. No caller can substitute another payload.
    return {condition:` AND EXISTS(SELECT 1 FROM pending_actions p WHERE p.id=? AND p.actor_id=? AND p.issuer=? AND p.subject=?
      AND p.resource=? AND p.link_id=? AND p.expected_revision=? AND p.kind=? AND p.payload_json=?
      AND p.status='pending' AND CAST(strftime('%s','now') AS INTEGER)<p.expires_at)`,
      args:[a.id,scope.actorId,scope.accessOwner.issuer,scope.accessOwner.subject,a.resource,id,revision,kind,a.payload] as Value[]};
  }
  private approvalIntent(scope:AdminCreateScope) {
    if(!scope.approval)return undefined;
    try{return pendingChange.parse(JSON.parse(scope.approval.payload));}catch{throw new CoreError('invalid-input');}
  }
  private effects(scope: Scope, op: 'create' | 'edit' | 'delete' | 'restore', link: LinkResult, versionId: string, hash: string,
    now: number, restoredFrom: number | null, idempotencyOperation: string = op, cleanupExpired=false, tags:string|null=null,
    attachment?:{event:string;auditId:string;mutation:Statement;retainUsage?:boolean},rules?:RuleWrite) {
    const event = attachment?.event ?? 'link.' + op;
    const proof='accessOwner' in scope ? (scope as AdminCreateScope).accessOwner : undefined;
    const approval='accessOwner' in scope ? (scope as AdminCreateScope).approval : undefined;
    // The final NOT NULL idempotency key is a transactional expiry fence. If
    // the signed assertion expires after the guarded mutation but before
    // completing its effects, a NULL key aborts the entire D1 batch. No
    // mutation anchor means no INSERT (and therefore no artificial error).
    // Only a newly inserted version may change tag relations. Keep retained
    // rows' timestamps, and fail the batch if the actual set differs.
    const tagWrites=tags===null ? [] : [
      this.s(`DELETE FROM link_tags WHERE link_id=? AND EXISTS (SELECT 1 FROM link_versions WHERE id=?)
        AND tag_id NOT IN (SELECT value FROM json_each(?))`,link.id,versionId,tags),
      this.s(`INSERT INTO link_tags(link_id,tag_id,created_at)
        SELECT ?,wanted.value,? FROM json_each(?) wanted
        WHERE EXISTS (SELECT 1 FROM link_versions WHERE id=?)
        AND NOT EXISTS (SELECT 1 FROM link_tags WHERE link_id=? AND tag_id=wanted.value)`,
        link.id,now,tags,versionId,link.id),
    ];
    const ruleWrites=rules ? [
      this.s(`DELETE FROM redirect_rules WHERE link_id=? AND EXISTS(SELECT 1 FROM link_versions WHERE id=?)`,link.id,versionId),
      this.s(`INSERT INTO redirect_rules(id,link_id,name,priority,enabled,conditions_json,destination_url,created_at,updated_at)
        SELECT json_extract(r.value,'$.id'),?,json_extract(r.value,'$.name'),r.key,json_extract(r.value,'$.enabled'),
          json_extract(r.value,'$.conditions'),json_extract(r.value,'$.destinationUrl'),
          COALESCE(json_extract(?, '$."' || json_extract(r.value,'$.id') || '"'),?),?
        FROM json_each(?) r WHERE EXISTS(SELECT 1 FROM link_versions WHERE id=?)`,
        link.id,rules.created,now,now,rules.json,versionId),
    ] : [];
    const rulesMatch=rules?' AND (SELECT '+RULES_JSON+' FROM links l WHERE l.id=?)=?':'';
    const tagsMatch=tags===null ? '' : ` AND (SELECT ${CURRENT_TAGS} FROM links l WHERE l.id=?)=?`;
    // The idempotency receipt is also a final transactional fence for the
    // approval. A suppressed consumption (including expiry during the batch)
    // must abort the entire link mutation, not become an applied link only.
    const approvalMatch=approval?' AND EXISTS(SELECT 1 FROM pending_actions WHERE id=? AND actor_id=? AND status=\'applied\' AND applied_version_id=?)':'';
    const effectKey=proof?`CASE WHEN ${CURRENT_DB_EXPIRY}${tagsMatch}${rulesMatch}${approvalMatch} THEN ? ELSE NULL END`:'?';
    const keyArgs=proof?[proof.expiresAtSeconds,...(tags===null?[]:[link.id,tags]),...(rules?[link.id,rules.json]:[]),
      ...(approval?[approval.id,scope.actorId,versionId]:[]),scope.idempotencyKey]:[scope.idempotencyKey];
    const consumeApproval=approval&&proof?[this.s(`UPDATE pending_actions SET status='applied',payload_json=NULL,
      resolved_at=CAST(strftime('%s','now') AS INTEGER),applied_revision=?,applied_version_id=?
      WHERE id=? AND actor_id=? AND issuer=? AND subject=? AND resource=? AND link_id=? AND expected_revision=? AND payload_json=?
      AND status='pending' AND CAST(strftime('%s','now') AS INTEGER)<expires_at AND EXISTS(SELECT 1 FROM link_versions WHERE id=?)`,
      link.revision,versionId,approval.id,scope.actorId,proof.issuer,proof.subject,approval.resource,link.id,link.revision-1,approval.payload,versionId)]:[];
    // Related writes need their new settings in the snapshot. Use the audit ID
    // as an earlier, per-batch anchor. If its guarded mutation is suppressed,
    // the NOT NULL version ID aborts the batch, including the revision change.
    const retain = attachment?.retainUsage
      ? ',retained_usage_count=(SELECT used_count FROM link_usage_limits WHERE link_id=links.id)' : '';
    const first=attachment
      ? this.s(`UPDATE links SET revision=revision+1,updated_at=?${retain} WHERE id=? AND changes()=1`,now,link.id)
      : this.s(`INSERT INTO audit_logs(id,actor_id,action,resource_id,result,request_id,created_at)
          SELECT ?,?,?,?,'applied',?,? FROM link_versions WHERE id=?`,
          uuidV7(now),scope.actorId,event,link.id,scope.requestId??null,now,versionId);
    const version=this.s(`INSERT INTO link_versions(id,link_id,version,snapshot_json,schema_version,change_type,change_summary,actor_id,restored_from_version,created_at)
      SELECT ${attachment?'CASE WHEN changes()=1 AND l.revision=? THEN ? ELSE NULL END':'?'},l.id,l.revision,${SNAPSHOT},1,?,?,?, ?,?
      FROM links l JOIN public_urls p ON p.link_id=l.id AND p.is_primary=1 WHERE l.id=?
        AND ${attachment?'EXISTS(SELECT 1 FROM audit_logs WHERE id=?)':'changes()=1'}`,
      ...(attachment?[link.revision]:[]),versionId,rules?.json??null,tags,op,event,scope.actorId,restoredFrom,now,link.id,...(attachment?[attachment.auditId]:[]));
    return [
      ...(attachment?[first,attachment.mutation,version]:[version,first]),
      this.s(`INSERT INTO outbox_events(id,event_type,resource_id,payload_json,created_at)
        SELECT ?,?,?,json_object('schemaVersion',1,'linkId',?,'revision',?),? FROM link_versions WHERE id=?`, uuidV7(now), event, link.id, link.id, link.revision, now, versionId),
      ...(cleanupExpired ? [this.s(`DELETE FROM idempotency_keys WHERE principal_id=? AND operation=? AND key=? AND expires_at<=?
        AND EXISTS (SELECT 1 FROM link_versions WHERE id=?)`,scope.actorId,idempotencyOperation,scope.idempotencyKey,now,versionId)] : []),
      ...tagWrites,
      ...ruleWrites,
      ...consumeApproval,
      this.s(`INSERT INTO idempotency_keys(principal_id,operation,key,request_hash,response_json,expires_at)
        SELECT ?,?,${effectKey},?,?,? FROM link_versions WHERE id=?`,
      scope.actorId, idempotencyOperation, ...keyArgs, hash, JSON.stringify(link), now+DAY_MS, versionId),
    ];
  }
  private async execute(statements: Statement[], changedIndex: number, expected: number[]) {
    const results = await this.db.batch(statements);
    if (results.length !== statements.length || results.some(x => !x.success)) throw new Error('Core D1 batch did not succeed');
    const changed = results[changedIndex]?.meta.changes;
    if (changed === 0) return false;
    if (changed !== 1 || expected.some(i => results[i]?.meta.changes !== 1)) throw new Error('Core D1 effect mismatch');
    return true;
  }
  async changePassword(scope: AdminCreateScope, id: string, revision: number, enrollment: Enrollment | null) {
    const owner = scope.accessOwner;
    requireCurrentOwner(owner);
    if (!RESOURCE_ID.test(id) || !Number.isSafeInteger(revision) || revision < 1 || revision >= Number.MAX_SAFE_INTEGER ||
        enrollment === undefined) throw new CoreError('invalid-input');
    const now = Date.now();
    const action = enrollment === null ? 'delete' : 'put';
    const operation = 'admin-v1-password-' + action, event = 'link.password.' + action;
    const settings = await this.digest(scope, [id, revision]);
    const intent = enrollment === null ? null : await passwordIntent(enrollment, scope, operation, settings);
    if (enrollment !== null && !intent) throw new CoreError('invalid-input');
    const hash = intent?.digest ?? settings;
    const replay = () => this.replay<PasswordResult>(scope, operation, hash, now, true, intent);
    const previous = await replay();
    if (previous) return previous;
    const proof = [scope.actorId, owner.issuer, owner.subject, owner.expiresAtSeconds];
    const read = () => this.first<{
      id: string | null; revision: number; status: LinkResult['status']; domain_id: string;
      normalized_slug: string; public_url_id: string; protected: number; no_rules: number;
    }>(`SELECT l.id,l.revision,l.status,p.domain_id,p.normalized_slug,p.id AS public_url_id,
        EXISTS(SELECT 1 FROM link_credentials WHERE link_id=l.id) AS protected, ${NO_REDIRECT_RULES} AS no_rules
      FROM principals a LEFT JOIN links l ON l.id=?
      LEFT JOIN public_urls p ON p.link_id=l.id AND p.is_primary=1
      WHERE ${PASSWORD_PERMITTED}`, id, ...proof);
    const classify = async (row: Awaited<ReturnType<typeof read>>): Promise<PasswordResult> => {
      const won = await replay();
      if (won) return won;
      if (!row) throw new CoreError('forbidden');
      if (!row.id) throw new CoreError('not-found');
      if (row.revision !== revision) throw new CoreError('stale');
      if (row.status === 'deleted') throw new CoreError('not-editable');
      if (enrollment === null && !row.protected) throw new CoreError('not-found');
      if (enrollment !== null && !row.no_rules) throw new CoreError('rules-restricted');
      throw new CoreError('stale');
    };
    const row = await read();
    if (!row?.id || row.revision !== revision || row.status === 'deleted' || !row.public_url_id ||
      (enrollment === null ? !row.protected : !row.no_rules)) return classify(row);
    const result: PasswordResult = {
      id, revision: revision + 1, status: row.status, publicUrlId: row.public_url_id,
      domainId: row.domain_id, slug: row.normalized_slug, updatedAt: now, passwordProtected: enrollment !== null,
    };
    const auditId = uuidV7(now);
    requireCurrentOwner(owner);
    const verifier = enrollment === null ? null : await createVerifier(enrollment.password);
    const mutation = verifier ? this.s(SET_PASSWORD, id, result.revision, verifier.hash_version,
      verifier.salt, verifier.password_hash, now, auditId) : this.s(REMOVE_PASSWORD, id, auditId);
    try {
      requireCurrentOwner(owner);
      const changed = await this.execute([
        this.s(PASSWORD_ANCHOR, auditId, scope.actorId, event, scope.requestId ?? null,
          now, id, revision, ...proof, Number(verifier !== null)),
        ...this.effects(scope, 'edit', result, uuidV7(now), hash, now, null, operation, true, null,
          { event, auditId, mutation }),
      ], 0, [1, 2, 3, 4, 6]);
      requireCurrentOwner(owner);
      if (changed) return result;
    } catch (error) {
      const won = await replay();
      if (won) return won;
      throw error;
    }
    return classify(await read());
  }

  async changeUsageLimit(scope: AdminCreateScope, id: string, revision: number, change: UsageChange) {
    const owner = scope.accessOwner;
    requireCurrentOwner(owner);
    if (!RESOURCE_ID.test(id) || !Number.isSafeInteger(revision) || revision < 1 || revision >= Number.MAX_SAFE_INTEGER ||
      (change.action === 'put' && (!validUsageLimit(change.limit) ||
        (change.confirmExhausted !== undefined && change.confirmExhausted !== true))) ||
      (change.action === 'reset' && (change.confirmReset !== true ||
        !Number.isSafeInteger(change.expectedUsedCount) || change.expectedUsedCount < 0))) {
      throw new CoreError('invalid-input');
    }
    const now = Date.now();
    const operation = 'admin-v1-usage-' + change.action;
    const event = 'link.usage.' + change.action;
    const requested = change.action === 'put' ? change.limit : null;
    const confirmed = change.action === 'put' && change.confirmExhausted === true;
    const expected = change.action === 'reset' ? change.expectedUsedCount : null;
    const hash = await this.digest(scope, [id, revision, requested?.maxCount, requested?.requiresConfirmation, confirmed, expected]);
    const replay = () => this.replay<UsageResult>(scope, operation, hash, now);
    const previous = await replay();
    if (previous) return previous;

    const proof = [scope.actorId, owner.issuer, owner.subject, owner.expiresAtSeconds];
    const read = () => this.first<{
      id: string | null; revision: number; status: LinkResult['status']; domain_id: string;
      normalized_slug: string; public_url_id: string; max_count: number | null; requires_confirmation: number | null;
      used_count: number; no_rules: number;
    }>(`SELECT l.id,l.revision,l.status,p.domain_id,p.normalized_slug,p.id AS public_url_id,
        u.max_count,u.requires_confirmation,COALESCE(u.used_count,l.retained_usage_count) AS used_count,
        ${NO_REDIRECT_RULES} AS no_rules
      FROM principals a LEFT JOIN links l ON l.id=?
      LEFT JOIN public_urls p ON p.link_id=l.id AND p.is_primary=1
      LEFT JOIN link_usage_limits u ON u.link_id=l.id WHERE ${USAGE_PERMITTED}`, id, ...proof);
    const classify = async (row: Awaited<ReturnType<typeof read>>): Promise<UsageResult> => {
      const won = await replay();
      if (won) return won;
      if (!row) throw new CoreError('forbidden');
      if (!row.id) throw new CoreError('not-found');
      if (row.revision !== revision) throw new CoreError('stale');
      if (row.status === 'deleted') throw new CoreError('not-editable');
      if (!requested && row.max_count === null) throw new CoreError('not-found');
      if (requested && !row.no_rules) throw new CoreError('rules-restricted');
      if (requested && requested.maxCount <= row.used_count && !confirmed) throw new CoreError('usage-exhausted');
      if (expected !== null && expected !== row.used_count) throw new CoreError('usage-changed');
      throw new CoreError('stale');
    };
    const row = await read();
    if (!row?.id || row.revision !== revision || row.status === 'deleted' || !row.public_url_id ||
      (requested ? !row.no_rules : row.max_count === null)) return classify(row);
    const result: UsageResult = {
      id, revision: revision + 1, status: row.status, publicUrlId: row.public_url_id,
      domainId: row.domain_id, slug: row.normalized_slug, updatedAt: now,
      usageLimit: change.action === 'reset'
        ? { maxCount: row.max_count!, requiresConfirmation: row.requires_confirmation === 1 } : requested,
    };
    const auditId = uuidV7(now);
    const args = requested ? [requested.maxCount, Number(requested.requiresConfirmation), now]
      : change.action === 'reset' ? [now] : [];
    const mutation = this.s(usageChanges[change.action], ...args, id, auditId);
    try {
      requireCurrentOwner(owner);
      const changed = await this.execute([
        this.s(USAGE_ANCHOR, auditId, scope.actorId, event, scope.requestId ?? null,
          now, id, revision, ...proof, change.action, Number(confirmed), requested?.maxCount ?? null, expected),
        ...this.effects(scope, 'edit', result, uuidV7(now), hash, now, null, operation, true, null,
          { event, auditId, mutation, retainUsage: change.action === 'delete' }),
      ], 0, [1, 2, 3, 4, 6]);
      requireCurrentOwner(owner);
      if (changed) return result;
    } catch (error) {
      const won = await replay();
      if (won) return won;
      throw error;
    }
    return classify(await read());
  }

  async changeAlias(scope:AdminCreateScope,id:string,revision:number,change:AliasChange):Promise<AliasResult> {
    const owner=scope.accessOwner;
    requireCurrentOwner(owner);
    if (!RESOURCE_ID.test(id) || !Number.isSafeInteger(revision) || revision<1 || revision>=Number.MAX_SAFE_INTEGER ||
        !RESOURCE_ID.test(change.action==='create'?change.domainId:change.aliasId) ||
        (change.action==='edit' && typeof change.enabled!=='boolean')) throw new CoreError('invalid-input');

    const now=Date.now();
    const operation=`admin-v1-alias-${change.action}` as const;
    const slug=change.action==='create'?normalizeSlug(change.slug):null;
    const targetId=change.action==='create'?change.domainId:change.aliasId;
    const enabled=change.action==='create' || (change.action==='edit' && change.enabled);
    const hash=await this.digest(scope,[id,revision,targetId,slug,enabled]);
    const replay=()=>this.replay<AliasResult>(scope,operation,hash,now);
    const existing=await replay();
    if (existing) return existing;

    const permitted=`a.id=? AND a.type='owner' AND a.enabled=1 AND a.external_issuer=? AND a.external_subject=? AND ${CURRENT_DB_EXPIRY}
      AND EXISTS(SELECT 1 FROM principal_permissions WHERE principal_id=a.id AND permission='links:read')
      AND EXISTS(SELECT 1 FROM principal_permissions WHERE principal_id=a.id AND permission='links:update')
      AND EXISTS(SELECT 1 FROM principal_permissions WHERE principal_id=a.id AND permission=?)`;
    const proof=[scope.actorId,owner.issuer,owner.subject,owner.expiresAtSeconds,aliasPermissions[operation]];
    const read=()=>this.first<{
      id:string|null;revision:number;status:LinkResult['status'];destination_url:string;alias_id:string|null;
      domain_id:string|null;hostname:string|null;normalized_slug:string;created_at:number;
    }>(`SELECT l.id,l.revision,l.status,l.destination_url,u.id AS alias_id,u.normalized_slug,u.created_at,
        d.id AS domain_id,d.hostname
      FROM principals a LEFT JOIN links l ON l.id=?
      LEFT JOIN public_urls u ON u.link_id=l.id AND u.id=? AND u.is_primary=0 AND u.deleted_at IS NULL
      LEFT JOIN domains d ON d.id=COALESCE(?,u.domain_id)
      WHERE ${permitted}`,id,change.action==='create'?null:targetId,change.action==='create'?targetId:null,...proof);
    const before=await read();
    if (!before) throw new CoreError('forbidden');
    if (!before.id) throw new CoreError('not-found');
    if (before.revision!==revision) {
      const won=await replay(); if (won) return won;
      throw new CoreError('stale');
    }
    if (before.status==='deleted') throw new CoreError('not-editable');
    if (change.action!=='create' && !before.alias_id) throw new CoreError('not-found');
    if (!before.domain_id || !before.hostname || !isPublicHostname(before.hostname)) throw new CoreError('ineligible');
    const host=enabled?new URL(normalizeDestination(before.destination_url)).hostname.replace(/\.+$/,''):null;
    const result:AliasResult={
      id,revision:revision+1,publicUrlId:before.alias_id??uuidV7(now),status:before.status,updatedAt:now,
      domainId:before.domain_id,domainHostname:before.hostname,slug:slug??before.normalized_slug,
      createdAt:change.action==='create'?now:before.created_at,enabled,deletedAt:change.action==='delete'?now:null,
    };
    const auditId=uuidV7(now);
    const anchored='EXISTS(SELECT 1 FROM audit_logs WHERE id=?)';
    const mutation=change.action==='create'
      ? this.s(`INSERT INTO public_urls(id,link_id,domain_id,normalized_slug,is_primary,enabled,created_at)
          SELECT ?,?,?,?,0,1,? WHERE ${anchored}`, result.publicUrlId,id,result.domainId,result.slug,now,auditId)
      : this.s(`UPDATE public_urls SET enabled=?,deleted_at=? WHERE id=? AND link_id=? AND is_primary=0
          AND domain_id=? AND normalized_slug=? AND deleted_at IS NULL AND ${anchored}`,
          Number(enabled),result.deletedAt,result.publicUrlId,id,result.domainId,result.slug,auditId);
    const room=`(SELECT COUNT(*) FROM public_urls WHERE link_id=links.id AND is_primary=0 AND deleted_at IS NULL) < ${MAX_ALIASES}`;
    try {
      requireCurrentOwner(owner);
      const changed=await this.execute([
        // The first guarded write is an audit marker unique to this batch.
        // No marker means no revision change or reservation, even after a race.
        this.s(`INSERT INTO audit_logs(id,actor_id,action,resource_id,result,request_id,created_at)
          SELECT ?,?,?,id,'applied',?,? FROM links WHERE id=? AND revision=? AND status=? AND deleted_at IS NULL
          AND destination_url=? AND EXISTS (SELECT 1 FROM principals a WHERE ${permitted})
          AND EXISTS (SELECT 1 FROM public_urls p WHERE p.link_id=links.id AND p.is_primary=1 AND p.enabled=1 AND p.deleted_at IS NULL)
          AND EXISTS (SELECT 1 FROM domains d WHERE d.id=? AND d.hostname=?
            AND (?=0 OR (d.status='active' AND d.verified_at IS NOT NULL)))
          AND NOT EXISTS (SELECT 1 FROM domains WHERE hostname=?)
          ${change.action==='create'?'AND '+room:''}`,
          auditId,scope.actorId,'link.alias.'+change.action,scope.requestId??null,now,id,revision,
          before.status,before.destination_url,...proof,result.domainId,result.domainHostname,Number(enabled),host),
        ...this.effects(scope,'edit',result,uuidV7(now),hash,now,null,operation,true,null,{event:'link.alias.'+change.action,auditId,mutation}),
      ],0,[1,2,3,4,6]);
      requireCurrentOwner(owner);
      if (changed) return result;
    } catch (error) {
      const won=await replay(); if (won) return won;
      if (error instanceof Error && error.message.includes('UNIQUE constraint failed: public_urls.domain_id, public_urls.normalized_slug')) {
        throw new CoreError('slug-taken');
      }
      throw error;
    }
    const won=await replay(); if (won) return won;
    const latest=await read();
    if (!latest) throw new CoreError('forbidden');
    if (latest.revision!==revision) throw new CoreError('stale');
    if (change.action==='create' && !await this.first(`SELECT 1 FROM links WHERE id=? AND ${room}`,id)) {
      throw new CoreError('alias-limit');
    }
    throw new CoreError('ineligible');
  }

  // Changes that matched zero rows never establish an audit anchor. Every
  // subsequent statement, including expired-key cleanup, is conditional on it.
  private commitClassification(scope:AdminCreateScope, change:Statement,
    {now,operation,event,id,hash}:{now:number;operation:string;event:string;id:string;hash:string}) {
    const auditId=uuidV7(now);
    return this.execute([
        change,
        this.s(`INSERT INTO audit_logs(id,actor_id,action,resource_id,result,request_id,created_at)
          SELECT ?,?,?,?,'applied',?,? WHERE changes()=1`,
          auditId, scope.actorId, event, id, scope.requestId ?? null, now),
        this.s(`INSERT INTO outbox_events(id,event_type,resource_id,payload_json,created_at)
          SELECT ?,?,?,json_object('schemaVersion',1,'resourceId',?),? FROM audit_logs WHERE id=?`,
          uuidV7(now), event, id, id, now, auditId),
        this.s(`DELETE FROM idempotency_keys WHERE principal_id=? AND operation=? AND key=? AND expires_at<=?
          AND EXISTS (SELECT 1 FROM audit_logs WHERE id=?)`, scope.actorId, operation, scope.idempotencyKey, now, auditId),
        this.s(`INSERT INTO idempotency_keys(principal_id,operation,key,request_hash,response_json,expires_at)
          SELECT ?,?,CASE WHEN ${CURRENT_DB_EXPIRY} THEN ? ELSE NULL END,?,?,? FROM audit_logs WHERE id=?`,
          scope.actorId, operation, scope.accessOwner.expiresAtSeconds, scope.idempotencyKey, hash, JSON.stringify({id}), now+DAY_MS, auditId),
      ], 0, [1,2,4]);
  }

  async createClassification(scope: AdminCreateScope, input:
    | { resource: 'folders'; name: string; parentId?: string | null }
    | { resource: 'tags'; name: string; color?: string | null }) {
    const owner = scope.accessOwner;
    requireCurrentOwner(owner);
    const now = Date.now();
    const name = input.name.trim().normalize('NFC');
    const normalized = name.normalize('NFKC').trim().toLowerCase();
    if (!normalized || name.length > 128) throw new CoreError('invalid-classification');
    const parentId = input.resource === 'folders' ? input.parentId ?? null : null;
    const color = input.resource === 'tags' ? input.color?.toUpperCase() ?? null : null;
    const operation = input.resource === 'folders' ? 'admin-v1-folder-create' : 'admin-v1-tag-create';
    const event = input.resource === 'folders' ? 'folder.create' : 'tag.create';
    const hash = await this.digest(scope, [name, parentId, color]);
    // The replay record stores only the generated ID. The digest binds all returned settings.
    const replay = () => this.replay<{id: string}>(scope, operation, hash, now);
    const result = (id: string) => input.resource === 'folders'
      ? {id, name, parentId, sortOrder: 0} : {id, name, color};
    const previous = await replay();
    if (previous) return result(previous.id);

    const id = uuidV7(now);
    const access = catalogAccess;
    const values = [scope.actorId, owner.issuer, owner.subject, owner.expiresAtSeconds, adminPermissions[operation]!] as const;
    const insert = input.resource === 'folders'
      ? this.s(`INSERT INTO folders(id,parent_id,name,normalized_name,sort_order,created_at,updated_at)
          SELECT ?,?,?,?,0,?,? FROM principals a WHERE ${access}
            AND (? IS NULL OR EXISTS (SELECT 1 FROM folders WHERE id=?))
            AND NOT EXISTS (SELECT 1 FROM folders WHERE parent_id IS ? AND normalized_name=?)`,
        id, parentId, name, normalized, now, now, ...values, parentId, parentId, parentId, normalized)
      : this.s(`INSERT INTO tags(id,name,normalized_name,color,created_at)
          SELECT ?,?,?,?,? FROM principals a WHERE ${access}
            AND NOT EXISTS (SELECT 1 FROM tags WHERE normalized_name=?)`,
        id, name, normalized, color, now, ...values, normalized);
    try {
      const changed = await this.commitClassification(scope, insert, {now,operation,event,id,hash});
      requireCurrentOwner(owner);
      if (changed) return result(id);
    } catch (error) {
      const winner = await replay();
      if (winner) return result(winner.id);
      throw error;
    }
    const winner = await replay();
    if (winner) return result(winner.id);
    const admission = await this.first<{parentValid: number}>(`
      SELECT (? IS NULL OR EXISTS (SELECT 1 FROM folders WHERE id=?)) AS parentValid
      FROM principals a WHERE ${access}`, parentId, parentId, ...values);
    if (!admission) throw new CoreError('forbidden');
    if (!admission.parentValid) throw new CoreError('invalid-classification');
    throw new CoreError('classification-taken');
  }

  async getClassification(scope:Pick<AdminCreateScope,'actorId'|'accessOwner'>,resource:'folders'|'tags',id:string,
                          permission='links:read') {
    const owner=scope.accessOwner;
    requireCurrentOwner(owner);
    const fields=resource==='folders'?'c.parent_id AS parentId,c.sort_order AS sortOrder':'c.color';
    const table=resource==='folders'?'folders':'tags';
    const item=await this.first<CatalogItem>(`SELECT c.id,c.name,${fields} FROM principals a
      LEFT JOIN ${table} c ON c.id=? WHERE ${catalogAccess}`,
    id,scope.actorId,owner.issuer,owner.subject,owner.expiresAtSeconds,permission);
    if (!item) throw new CoreError('forbidden');
    if (!item.id) throw new CoreError('not-found');
    const etag=await catalogTag(item);
    requireCurrentOwner(owner);
    return {item,etag};
  }

  async changeClassification(scope:AdminCreateScope,id:string,ifMatch:string,change:CatalogRequest) {
    const owner=scope.accessOwner;
    requireCurrentOwner(owner);
    const now=Date.now();
    const kind=change.resource==='folders'?'folder':'tag';
    const action=change.patch===null?'delete':'update';
    const operation='admin-v1-'+kind+'-'+action;
    const permission=adminPermissions[operation]!;
    const event=kind+'.'+action;
    const name=change.patch?.name?.trim().normalize('NFC');
    const parent=change.resource==='folders'?change.patch?.parentId:undefined;
    const color=change.resource==='tags'?change.patch?.color:undefined;
    if (!RESOURCE_ID.test(id) || (parent!=null && !RESOURCE_ID.test(parent)) ||
        (name!==undefined && (!name || name.length>128 || /[\u0000-\u001f\u007f-\u009f]/.test(name))) ||
        (color!=null && !/^#[0-9a-fA-F]{6}$/.test(color))) throw new CoreError('invalid-classification');
    const hash=await this.digest(scope,[id,ifMatch,name,parent!==undefined,parent,color!==undefined,color?.toUpperCase()]);
    const replay=()=>this.replay<{id:string}>(scope,operation,hash,now);
    const current=()=>this.getClassification(scope,change.resource,id,permission);
    const previous=await replay();
    if (previous) return previous;

    try {
      const {item,etag}=await current();
      if (etag!==ifMatch) throw new CoreError('stale');
      const nextName=name ?? item.name;
      const normalized=nextName.normalize('NFKC').trim().toLowerCase();
      if (!normalized) throw new CoreError('invalid-classification');
      const access=`EXISTS(SELECT 1 FROM principals a WHERE ${catalogAccess})`;
      const principal=[scope.actorId,owner.issuer,owner.subject,owner.expiresAtSeconds,permission];
      let statement:Statement;
      if ('parentId' in item) {
        // Compare every field of the representation inside the actual write.
        const where=`id=? AND name=? AND parent_id IS ? AND sort_order=? AND ${access}`;
        const args=[id,item.name,item.parentId,item.sortOrder,...principal];
        const nextParent=parent===undefined?item.parentId:parent;
        if (change.patch && nextName===item.name && nextParent===item.parentId) throw new CoreError('invalid-classification');
        statement=change.patch===null
          ? this.s(`DELETE FROM folders WHERE ${where} AND NOT EXISTS(SELECT 1 FROM links WHERE folder_id=?)
              AND NOT EXISTS(SELECT 1 FROM folders WHERE parent_id=?)`,...args,id,id)
          : this.s(`UPDATE folders SET name=?,normalized_name=?,parent_id=?,updated_at=? WHERE ${where}
              AND ${validParent} AND NOT EXISTS(SELECT 1 FROM folders WHERE parent_id IS ? AND normalized_name=? AND id<>?)`,
            nextName,normalized,nextParent,now,...args,nextParent,nextParent,nextParent,id,nextParent,normalized,id);
      } else {
        const where=`id=? AND name=? AND color IS ? AND ${access}`;
        const args=[id,item.name,item.color,...principal];
        const nextColor=color===undefined?item.color:color?.toUpperCase()??null;
        if (change.patch && nextName===item.name && nextColor===item.color) throw new CoreError('invalid-classification');
        statement=change.patch===null
          ? this.s(`DELETE FROM tags WHERE ${where} AND NOT EXISTS(SELECT 1 FROM link_tags WHERE tag_id=?)`,...args,id)
          : this.s(`UPDATE tags SET name=?,normalized_name=?,color=? WHERE ${where}
              AND NOT EXISTS(SELECT 1 FROM tags WHERE normalized_name=? AND id<>?)`,
            nextName,normalized,nextColor,...args,normalized,id);
      }
      if (await this.commitClassification(scope,statement,{now,operation,event,id,hash})) {
        requireCurrentOwner(owner);
        return {id};
      }
      // Diagnose a failed conditional write without exposing a resource or
      // its usage after an intervening permission change.
      if ((await current()).etag!==ifMatch) throw new CoreError('stale');
      if (change.patch===null) throw new CoreError('classification-in-use');
      if (parent!=null && !await this.first('SELECT 1 WHERE '+validParent,parent,parent,parent,id)) {
        throw new CoreError('invalid-classification');
      }
      throw new CoreError('classification-taken');
    } catch (error) {
      // Another request may already have committed this exact edit/delete,
      // including between the replay check and the first resource read.
      const winner=await replay();
      if (winner) return winner;
      throw error;
    }
  }

  async duplicate(scope: AdminCreateScope, id: string, revision: number): Promise<LinkResult> {
    requireCurrentOwner(scope.accessOwner);
    const hash = await this.digest(scope,[id,revision]);
    const replay = await this.replay(scope,'admin-v1-duplicate',hash,Date.now());
    if (replay) return replay;
    const owner = scope.accessOwner;
    const row = await this.first<{domainId:string;destinationUrl:string;title:string;description:string|null;revision:number;status:string;limited:number;protected:number}>(
      `SELECT p.domain_id AS domainId,l.destination_url AS destinationUrl,l.title,l.description,l.revision,l.status,
        EXISTS(SELECT 1 FROM link_credentials WHERE link_id=l.id) AS protected,
        EXISTS(SELECT 1 FROM link_usage_limits u WHERE u.link_id=l.id) AS limited
       FROM links l JOIN public_urls p ON p.link_id=l.id AND p.is_primary=1
       JOIN principals a ON a.id=? AND a.enabled=1 AND a.type='owner' AND a.external_issuer=? AND a.external_subject=?
       WHERE l.id=? AND ${CURRENT_DB_EXPIRY} AND EXISTS(SELECT 1 FROM principal_permissions g
        WHERE g.principal_id=a.id AND g.permission='links:read')`,scope.actorId,owner.issuer,owner.subject,id,owner.expiresAtSeconds);
    if (!row) throw new CoreError('not-found');
    if (row.revision!==revision) throw new CoreError('stale');
    if (row.status==='deleted') throw new CoreError('not-editable');
    // Copying only the destination would publish an unrestricted copy.
    if (row.protected) throw new CoreError('password-restricted');
    if (row.limited) throw new CoreError('usage-restricted');
    return this.reserve(scope,{domainId:row.domainId,destinationUrl:row.destinationUrl,title:row.title,
      description:row.description??undefined},{id,revision});
  }

  async create(scope: Scope | AdminCreateScope, incoming: CreateLink, protection?: Enrollment): Promise<LinkResult> {
    // Reject a missed separation of secret fields at the adapter boundary.
    if ('password' in incoming) throw new CoreError('invalid-input');
    return this.reserve(scope, incoming, undefined, protection);
  }

  private async reserve(scope: Scope | AdminCreateScope, incoming: CreateLink, source?: {id:string;revision:number},
    protection?: Enrollment): Promise<LinkResult> {
    const now = Date.now();
    const proof = 'accessOwner' in scope ? scope.accessOwner : undefined;
    const assignment=assignmentValues(incoming);
    // A new link has no relations. An explicit [] has the same intent as omission.
    const initialTags=assignment.tags==='[]' ? null : assignment.tags;
    const initialLimit = incoming.usageLimit;
    if (initialLimit !== undefined && !validUsageLimit(initialLimit)) throw new CoreError('invalid-input');
    const needsRead=!!assignment.folderId || initialTags!==null || !!initialLimit || protection !== undefined;
    if (!proof && needsRead) throw new CoreError('forbidden');
    const operation = source ? 'admin-v1-duplicate' : proof ? 'admin-v1-create' : 'create';
    if(proof)requireCurrentOwner(proof);
    const accessCondition = proof ? `AND a.type='owner' AND a.external_issuer=? AND a.external_subject=? AND ${CURRENT_DB_EXPIRY}
      AND EXISTS (SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission='links:create')
      ${protection !== undefined ? PASSWORD_PERMISSION : ''}
      ${needsRead ? "AND EXISTS(SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission='links:read')" : ''}` : '';
    const sourceGuard = source ? `AND EXISTS(SELECT 1 FROM links src JOIN public_urls p ON p.link_id=src.id
      WHERE src.id=? AND src.revision=? AND src.status<>'deleted'
        AND NOT EXISTS(SELECT 1 FROM link_credentials WHERE link_id=src.id)
        AND NOT EXISTS(SELECT 1 FROM link_usage_limits WHERE link_id=src.id) AND p.is_primary=1 AND p.enabled=1 AND p.domain_id=d.id)
      AND EXISTS(SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission='links:read')` : '';
    const accessValues = proof ? [proof.issuer,proof.subject,proof.expiresAtSeconds] : [];
    const url = normalizeDestination(incoming.destinationUrl);
    const title = incoming.title?.trim() ?? '';
    const description = incoming.description ?? null;
    if (title.length > 512 || (description?.length ?? 0) > 4096) throw new CoreError('invalid-input');
    const customSlug = incoming.slug === undefined ? null : normalizeSlug(incoming.slug);
    const intent = [incoming.domainId,url,title,description,customSlug];
    if (needsRead) intent.push('classification',assignment.folderId??null,assignment.tags??'[]');
    if (initialLimit) intent.push('usage-limit', String(initialLimit.maxCount), String(initialLimit.requiresConfirmation));
    const settings = await this.digest(scope, source ? [source.id,source.revision] : intent);
    const credentialIntent = protection === undefined ? null : await passwordIntent(protection, scope, operation, settings);
    if (protection !== undefined && !credentialIntent) throw new CoreError('invalid-input');
    const hash = credentialIntent?.digest ?? settings;
    const replay = await this.replay(scope, operation, hash, now, needsRead, credentialIntent);
    if (replay) return replay;
    const domain = await this.first<{id: string; hostname: string}>(`SELECT id,hostname FROM domains
      WHERE status='active' AND verified_at IS NOT NULL AND (CASE WHEN ? IS NULL THEN is_default=1 ELSE id=? END)`,
      incoming.domainId ?? null, incoming.domainId ?? null);
    if (!domain || domain.hostname.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(domain.hostname)) {
      throw new CoreError('ineligible');
    }
    const destinationHost = new URL(url).hostname.replace(/\.+$/, '');
    if (await this.first('SELECT id FROM domains WHERE hostname=?', destinationHost)) throw new CoreError('invalid-input');
    if (protection && !await this.first(`SELECT 1 FROM principals a WHERE a.id=? AND a.enabled=1 ${accessCondition}`,
      scope.actorId, ...accessValues)) throw new CoreError('forbidden');
    const verifier = protection ? await createVerifier(protection.password) : null;
    const attachments = Number(!!initialLimit) + Number(!!verifier);
    for (let attempt = 0; attempt < (customSlug === null ? 6 : 1); attempt++) {
      const slug = customSlug ?? randomSlug();
      const link: LinkResult = {id: uuidV7(now), publicUrlId: uuidV7(now), domainId: domain.id, slug, revision: 1, status: 'active', updatedAt: now, domainHostname: domain.hostname};
      try {
        if(proof)requireCurrentOwner(proof);
        const changed = await this.execute([
          // External creates clean expired idempotency only after a real
          // authorized mutation anchor, including when expiry falls mid-batch.
          ...(proof ? [] : [this.guardKey(scope, operation, now)]),
          this.s(`INSERT INTO links(id,destination_url,title,description,status,redirect_status,is_favorite,query_policy,revision,created_at,updated_at,folder_id)
            SELECT ?,?,?,?,'active',302,0,'discard',1,?,?,? FROM domains d JOIN principals a ON a.id=? AND a.enabled=1
            WHERE d.id=? AND d.hostname=? AND d.status='active' AND d.verified_at IS NOT NULL
            AND (? IS NOT NULL OR d.is_default=1) AND NOT EXISTS (SELECT 1 FROM domains WHERE hostname=?) ${accessCondition} ${sourceGuard}
            AND ${VALID_ASSIGNMENT}`,
          link.id, url, title, description, now, now, assignment.folderId??null, scope.actorId, domain.id, domain.hostname, incoming.domainId ?? null, destinationHost, ...accessValues,...(source?[source.id,source.revision]:[]),...assignment.guard),
          // The NOT NULL reservation ID rolls back any missing restriction.
          // Every initial attachment requires the preceding insert to succeed.
          ...(initialLimit ? [this.s(`INSERT INTO link_usage_limits(link_id,max_count,requires_confirmation,updated_at)
            SELECT ?,?,?,? WHERE changes()=1`, link.id, initialLimit.maxCount, Number(initialLimit.requiresConfirmation), now)] : []),
          ...(verifier ? [this.s(`INSERT INTO link_credentials(link_id,credential_revision,hash_version,salt,password_hash,updated_at)
            SELECT ?,1,?,?,?,? WHERE changes()=1`, link.id, verifier.hash_version, verifier.salt, verifier.password_hash, now)] : []),
          this.s(`INSERT INTO public_urls(id,link_id,domain_id,normalized_slug,is_primary,enabled,created_at)
            SELECT CASE WHEN changes()=1 THEN ? ELSE NULL END,?,?,?,1,1,? FROM links WHERE id=?`,
            link.publicUrlId,link.id,link.domainId,slug,now,link.id),
          ...this.effects(scope, 'create', link, uuidV7(now), hash, now, null, operation, !!proof, initialTags),
        ], proof?0:1, proof
          ? [...Array.from({length:4+attachments}, (_, i) => i+1), (initialTags===null ? 6 : 8)+attachments]
          : [2,3,4,5,6]);
        if(proof)requireCurrentOwner(proof);
        if (!changed) {
          if (proof && !await this.first(`SELECT 1 FROM principals a WHERE a.id=? AND a.enabled=1 ${accessCondition}`,
            scope.actorId, ...accessValues)) throw new CoreError('forbidden');
          if (needsRead && !await this.first(`SELECT 1 WHERE ${VALID_ASSIGNMENT}`,...assignment.guard)) {
            throw new CoreError('invalid-classification');
          }
          if (source) {
            const won = await this.replay(scope,operation,hash,now);
            if (won) return won;
            throw new CoreError('stale');
          }
          throw new CoreError('ineligible');
        }
        return link;
      } catch (error) {
        const won = await this.replay(scope, operation, hash, now, needsRead, credentialIntent);
        if (won) return won;
        // Retry and classify only the reservation uniqueness constraint; unrelated provider errors propagate.
        if (!(error instanceof Error) || !error.message.includes('UNIQUE constraint failed: public_urls.domain_id, public_urls.normalized_slug')) throw error;
        if (customSlug !== null) throw new CoreError('slug-taken');
      }
    }
    throw new CoreError('slug-exhausted');
  }

  async edit(scope: AdminCreateScope, id: string, revision: number, incoming: EditLink, restoredFrom?: number, restoreRules=false): Promise<LinkResult> {
    const approved=this.approvalIntent(scope);
    if(approved){
      if(restoredFrom!==undefined||restoreRules||(approved.kind!=='edit'&&approved.kind!=='status'))throw new CoreError('invalid-input');
      const expected=approved.kind==='edit'?approved.patch:{status:approved.status};
      const same=JSON.stringify(Object.entries(incoming).sort(([a],[b])=>a.localeCompare(b)))===
        JSON.stringify(Object.entries(expected).sort(([a],[b])=>a.localeCompare(b)));
      if(!same)throw new CoreError('invalid-input');
    }
    return this.updateSettings(scope,id,revision,incoming,restoredFrom===undefined?'admin-v1-edit':'admin-v1-version',restoredFrom,undefined,restoreRules);
  }

  async replaceRules(scope:AdminCreateScope,id:string,revision:number,rules:DraftRule[]):Promise<LinkResult> {
    const parsed=rulesInput.safeParse({rules});
    if (!parsed.success) throw new CoreError('invalid-input');
    return this.updateSettings(scope,id,revision,{},'admin-v1-set-rules',undefined,parsed.data.rules);
  }

  async replaceTags(scope:AdminCreateScope,id:string,revision:number,tagIds:string[]):Promise<LinkResult> {
    return this.updateSettings(scope,id,revision,{tagIds},'admin-v1-set-tags');
  }

  private async updateSettings(scope:AdminCreateScope,id:string,revision:number,incoming:EditLink,
    operation:'admin-v1-edit'|'admin-v1-version'|'admin-v1-set-tags'|'admin-v1-set-rules',
    restoredFrom?:number,proposedRules?:DraftRule[],restoreRules=false):Promise<LinkResult> {
    if (!Number.isSafeInteger(revision) || revision < 1 || revision === Number.MAX_SAFE_INTEGER ||
        (restoredFrom===undefined && !proposedRules && Object.keys(incoming).length === 0)) throw new CoreError('invalid-input');
    const now=Date.now();
    requireCurrentOwner(scope.accessOwner);
    const approved=this.approvalIntent(scope);
    if(approved&&(operation!=='admin-v1-edit'||(approved.kind!=='edit'&&approved.kind!=='status')))throw new CoreError('invalid-input');
    const approvalGuard=this.approvalGuard(scope,approved?.kind??'edit',id,revision);
    const accessCondition=`a.id=? AND a.enabled=1 AND a.type='owner' AND a.external_issuer=? AND a.external_subject=? AND ${CURRENT_DB_EXPIRY}
      AND EXISTS (SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission=?)
      AND EXISTS (SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission='links:read')`;
    const accessValues=[scope.actorId,scope.accessOwner.issuer,scope.accessOwner.subject,scope.accessOwner.expiresAtSeconds,restoredFrom===undefined?'links:update':'links:restore'];
    const authorized=()=>this.first(`SELECT 1 FROM principals a WHERE ${accessCondition}`,...accessValues);
    if (!await authorized()) throw new CoreError('forbidden');
    if (restoredFrom!==undefined) {
      if (!Number.isSafeInteger(restoredFrom)||restoredFrom<1) throw new CoreError('invalid-input');
      const row=await this.first<{snapshot_json:string}>(`SELECT v.snapshot_json FROM link_versions v
        JOIN public_urls p ON p.link_id=v.link_id AND p.is_primary=1
        WHERE v.link_id=? AND v.version=? AND v.schema_version=1 AND v.change_type<>'delete'
        AND json_extract(v.snapshot_json,'$.domainId')=p.domain_id AND json_extract(v.snapshot_json,'$.slug')=p.normalized_slug
        AND EXISTS(SELECT 1 FROM principals a WHERE ${accessCondition})`,id,restoredFrom,...accessValues);
      if (!row) throw new CoreError('not-found');
      const snapshot=JSON.parse(row.snapshot_json);
      if (restoreRules && snapshot.rules!==undefined) {
        const settings=savedRules.safeParse(snapshot.rules);
        if (!settings.success) throw new CoreError('invalid-input');
        proposedRules=settings.data;
      }
      if (typeof snapshot.destinationUrl!=='string'||typeof snapshot.title!=='string'||
          (snapshot.description!==null && typeof snapshot.description!=='string')||
          !['active','paused'].includes(snapshot.status)) throw new CoreError('invalid-input');
      if (snapshot.isFavorite!==0 && snapshot.isFavorite!==1) throw new CoreError('invalid-input');
      const fromSnapshot=(value:number|null)=>{
        if (value===null) return null;
        if (!Number.isSafeInteger(value)||value<0||value>253402300799999) throw new CoreError('invalid-input');
        return new Date(value).toISOString();
      };
      // Pre-classification snapshots lack both keys. Preserve today's settings
      // on restore, rather than interpreting missing data as a removal.
      incoming={folderId:snapshot.folderId,tagIds:snapshot.tagIds,startsAt:fromSnapshot(snapshot.startsAt),expiresAt:fromSnapshot(snapshot.expiresAt),
        isFavorite:snapshot.isFavorite===1,destinationUrl:snapshot.destinationUrl,title:snapshot.title,description:snapshot.description,status:snapshot.status};
    }
    const destination=incoming.destinationUrl===undefined?undefined:normalizeDestination(incoming.destinationUrl);
    const title=restoredFrom===undefined?incoming.title?.trim():incoming.title;
    const description=incoming.description;
    const assignment=assignmentValues(incoming);
    const favorite = incoming.isFavorite;
    const start=timestamp(incoming.startsAt);
    const end=timestamp(incoming.expiresAt);
    if (favorite !== undefined && typeof favorite !== 'boolean') throw new CoreError('invalid-input');
    if ((title?.length??0)>512 || (description?.length??0)>4096 ||
        (incoming.status!==undefined && incoming.status!=='active' && incoming.status!=='paused') ||
        (destination===undefined && title===undefined && description===undefined && incoming.status===undefined && favorite===undefined && start===undefined && end===undefined &&
          assignment.folderId===undefined && assignment.tags===null && !proposedRules)) throw new CoreError('invalid-input');
    // Preserve absence versus explicit null, and hash the exact normalized intent.
    // Keep the original request hash for retries of pre-favorite edits.
    const intent = [id,revision,destination,title,description!==undefined,description,incoming.status];
    if (favorite !== undefined) intent.push(favorite);
    if (start!==undefined||end!==undefined) intent.push(start!==undefined,start,end!==undefined,end);
    if (assignment.folderId!==undefined || assignment.tags!==null) {
      intent.push('classification',assignment.folderId!==undefined,assignment.folderId,assignment.tags);
    }
    if (proposedRules) intent.push(JSON.stringify(proposedRules));
    const hash = await this.digest(scope, restoredFrom===undefined?intent:[id,revision,restoredFrom]);
    const replay=await this.replay(scope,operation,hash,now);
    if (replay) return replay;
    const old=await this.first<{id:string;domain_id:string;normalized_slug:string;hostname:string;revision:number;status:string;destination_url:string;starts_at:number|null;expires_at:number|null}>(
      `SELECT p.id,p.domain_id,p.normalized_slug,d.hostname,l.revision,l.status,l.destination_url,l.starts_at,l.expires_at
       FROM public_urls p JOIN links l ON l.id=p.link_id JOIN domains d ON d.id=p.domain_id
       WHERE l.id=? AND p.is_primary=1 AND EXISTS (SELECT 1 FROM principals a WHERE ${accessCondition})`,id,...accessValues);
    if (!old) {if (!await authorized()) throw new CoreError('forbidden');throw new CoreError('not-found');}
    if (old.revision!==revision || old.status==='deleted') {
      const won=await this.replay(scope,operation,hash,now);if(won)return won;
      if (!await authorized()) throw new CoreError('forbidden');
      throw new CoreError(old.revision!==revision?'stale':'not-editable');
    }
    let ruleWrite:RuleWrite|undefined;
    if (proposedRules) {
      const prior=await this.first<{created:string}>(`SELECT json_group_object(id,created_at) AS created
        FROM redirect_rules WHERE link_id=? AND EXISTS(SELECT 1 FROM principals a WHERE ${accessCondition})`,
        id,...accessValues);
      const created=prior?.created??'{}';
      const existing:Record<string,number>=JSON.parse(created);
      const rules=proposedRules.map(rule=>({
        id:rule.id??uuidV7(now),name:rule.name.trim(),enabled:rule.enabled,conditions:rule.conditions,
        destinationUrl:normalizeDestination(rule.destinationUrl),
      }));
      const hosts=JSON.stringify(rules.map(rule=>new URL(rule.destinationUrl).hostname.replace(/\.+$/,'')));
      if (restoredFrom===undefined && proposedRules.some(rule=>rule.id && !Object.hasOwn(existing,rule.id))) {
        const won=await this.replay(scope,operation,hash,now);
        if (won) return won;
        if (!await authorized()) throw new CoreError('forbidden');
        throw new CoreError('invalid-input');
      }
      if (!await this.first('SELECT 1 WHERE '+NO_RULE_LOOPS,hosts)) throw new CoreError('invalid-input');
      ruleWrite={json:JSON.stringify(rules),created,hosts};
    }
    const startsAt=start===undefined?old.starts_at:start;
    const expiresAt=end===undefined?old.expires_at:end;
    if (startsAt!==null&&expiresAt!==null&&startsAt>=expiresAt) throw new CoreError('invalid-input');
    if (restoredFrom!==undefined && restoredFrom>=revision) throw new CoreError('invalid-input');
    if (old.status!=='active' && old.status!=='paused') throw new CoreError('invalid-input');
    if (old.hostname.length>253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(old.hostname))
      throw new CoreError('ineligible');
    const host=new URL(destination??normalizeDestination(old.destination_url)).hostname.replace(/\.+$/,'');
    if (await this.first('SELECT id FROM domains WHERE hostname=?',host)) throw new CoreError('invalid-input');
    const link:LinkResult={id,publicUrlId:old.id,domainId:old.domain_id,slug:old.normalized_slug,
      revision:revision+1,status:incoming.status??old.status,updatedAt:now,domainHostname:old.hostname};
    try {
      requireCurrentOwner(scope.accessOwner);
      const changed=await this.execute([
        this.s(`UPDATE links AS l SET destination_url=COALESCE(?,destination_url),title=COALESCE(?,title),
          description=CASE WHEN ?=1 THEN ? ELSE description END,is_favorite=COALESCE(?,is_favorite),
          folder_id=CASE WHEN ?=1 THEN ? ELSE folder_id END,
          starts_at=?,expires_at=?,status=?,updated_at=?,revision=revision+1
          WHERE id=? AND revision=? AND status<>'deleted'
          AND EXISTS (SELECT 1 FROM principals a WHERE ${accessCondition})
          AND EXISTS (SELECT 1 FROM public_urls p JOIN domains d ON d.id=p.domain_id
            WHERE p.link_id=l.id AND p.id=? AND p.is_primary=1 AND p.enabled=1 AND p.deleted_at IS NULL
              AND d.id=? AND d.hostname=? AND (?='paused' OR (d.status='active' AND d.verified_at IS NOT NULL)))
          AND NOT EXISTS (SELECT 1 FROM domains WHERE hostname=?)
          AND ${VALID_ASSIGNMENT} ${ruleWrite?'AND '+NO_RULE_LOOPS:''}
          ${proposedRules?.length?'AND '+NO_CAPTURE_RESTRICTIONS:''}${approvalGuard.condition}`,destination??null,title??null,description!==undefined?1:0,
          description??null,favorite === undefined ? null : Number(favorite),assignment.folderId===undefined?0:1,assignment.folderId??null,
          startsAt,expiresAt,link.status,now,id,revision,...accessValues,old.id,old.domain_id,old.hostname,link.status,host,
          ...assignment.guard,...(ruleWrite?[ruleWrite.hosts]:[]),...approvalGuard.args),
        ...this.effects(scope,restoredFrom===undefined?'edit':'restore',link,uuidV7(now),hash,now,restoredFrom??null,operation,true,assignment.tags,
          undefined,ruleWrite),
      ],0,[1,2,3,...(scope.approval?[(assignment.tags===null?5:7)+(ruleWrite?2:0)]:[]),
        (assignment.tags===null?5:7)+(ruleWrite?2:0)+(scope.approval?1:0)]);
      requireCurrentOwner(scope.accessOwner);
      if (!changed) {
        if (!await authorized()) throw new CoreError('forbidden');
        const won=await this.replay(scope,operation,hash,now);if(won)return won;
        const latest=await this.first<{revision:number;status:string;unrestricted:number}>(
          `SELECT l.revision,l.status,(${NO_CAPTURE_RESTRICTIONS}) AS unrestricted
            FROM links l WHERE l.id=? AND EXISTS (SELECT 1 FROM principals a WHERE ${accessCondition})`,id,...accessValues);
        if (!latest) throw new CoreError('not-found');
        if (latest.revision!==revision) throw new CoreError('stale');
        if (latest.status==='deleted') throw new CoreError('not-editable');
        if (proposedRules?.length && !latest.unrestricted) throw new CoreError('rules-restricted');
        if (!await this.first(`SELECT 1 WHERE ${VALID_ASSIGNMENT}`,...assignment.guard)) throw new CoreError('invalid-classification');
        throw new CoreError('ineligible');
      }
      return link;
    } catch(error) {
      const won=await this.replay(scope,operation,hash,now);if(won)return won;
      throw error;
    }
  }

  /** Dedicated external transitions preserve the established logical-delete
   * reservation semantics, but repeat the exact authenticated owner,
   * operation-specific permission, read grant and expiry in the D1 CAS. */
  async adminTransition(scope:AdminCreateScope,op:'delete'|'restore',id:string,revision:number):Promise<LinkResult> {
    requireCurrentOwner(scope.accessOwner);
    if(!Number.isSafeInteger(revision)||revision<1||revision===Number.MAX_SAFE_INTEGER||
       (op!=='delete'&&op!=='restore'))throw new CoreError('invalid-input');
    const now=Date.now(),operation=op==='delete'?'admin-v1-delete':'admin-v1-restore';
    const deleting=op==='delete';
    const approved=this.approvalIntent(scope);
    if(approved&&approved.kind!==(deleting?'trash':'restore'))throw new CoreError('invalid-input');
    const approvalGuard=this.approvalGuard(scope,deleting?'trash':'restore',id,revision);
    const permission=deleting?'links:delete':'links:restore';
    const accessCondition=`a.id=? AND a.enabled=1 AND a.type='owner' AND a.external_issuer=? AND a.external_subject=? AND ${CURRENT_DB_EXPIRY}
      AND EXISTS(SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission=?)
      AND EXISTS(SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission='links:read')`;
    const accessValues=[scope.actorId,scope.accessOwner.issuer,scope.accessOwner.subject,scope.accessOwner.expiresAtSeconds,permission];
    const authorized=()=>this.first(`SELECT 1 FROM principals a WHERE ${accessCondition}`,...accessValues);
    if(!await authorized())throw new CoreError('forbidden');
    const hash=await this.digest(scope,[id,revision]);
    const replay=await this.replay(scope,operation,hash,now);if(replay)return replay;
    const old=await this.first<{id:string;domain_id:string;normalized_slug:string;hostname:string;revision:number;status:string;
      destination_url:string;deleted_from_status:'active'|'paused'|null;deleted_at:number|null;primary_deleted_at:number|null;enabled:number}>(
      `SELECT p.id,p.domain_id,p.normalized_slug,d.hostname,l.revision,l.status,l.destination_url,
        l.deleted_from_status,l.deleted_at,p.deleted_at AS primary_deleted_at,p.enabled
      FROM public_urls p JOIN links l ON l.id=p.link_id JOIN domains d ON d.id=p.domain_id
      WHERE l.id=? AND p.is_primary=1 AND EXISTS(SELECT 1 FROM principals a WHERE ${accessCondition})`,id,...accessValues);
    if(!old){if(!await authorized())throw new CoreError('forbidden');throw new CoreError('not-found');}
    if(old.revision!==revision||(deleting?old.status==='deleted':old.status!=='deleted')){
      const won=await this.replay(scope,operation,hash,now);if(won)return won;
      if(!await authorized())throw new CoreError('forbidden');
      throw new CoreError('stale');
    }
    if(old.hostname.length>253||!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(old.hostname))
      throw new CoreError('ineligible');
    // Deleted rows are only restored to their exact captured active/paused
    // state. Invalid reservation linkage or provenance never creates a new URL.
    const prior=deleting?old.status:old.deleted_from_status;
    if(prior!=='active'&&prior!=='paused')throw new CoreError('ineligible');
    if(deleting?(old.enabled!==1||old.deleted_at!==null||old.primary_deleted_at!==null||old.deleted_from_status!==null):
      (old.enabled!==0||old.deleted_at===null||old.primary_deleted_at!==old.deleted_at))throw new CoreError('ineligible');
    // Deletion remains possible even if the old destination or domain is no
    // longer eligible; restore must never reactivate a known self loop.
    const host=deleting?null:new URL(normalizeDestination(old.destination_url)).hostname.replace(/\.+$/,'');
    if(host!==null&&await this.first('SELECT id FROM domains WHERE hostname=?',host))throw new CoreError('invalid-input');
    const link:LinkResult={id,publicUrlId:old.id,domainId:old.domain_id,slug:old.normalized_slug,domainHostname:old.hostname,
      revision:revision+1,status:deleting?'deleted':prior,updatedAt:now};
    try{
      requireCurrentOwner(scope.accessOwner);
      const changed=await this.execute([
        this.s(`UPDATE links SET deleted_from_status=CASE WHEN ?=1 THEN status ELSE NULL END,
          status=?,deleted_at=?,updated_at=?,revision=revision+1
          WHERE id=? AND revision=? AND status=? AND deleted_at IS ? AND deleted_from_status IS ?
          AND (?=1 OR destination_url=?)
          AND EXISTS(SELECT 1 FROM principals a WHERE ${accessCondition})
          AND EXISTS(SELECT 1 FROM public_urls p JOIN domains d ON d.id=p.domain_id
            WHERE p.link_id=links.id AND p.id=? AND p.is_primary=1 AND p.enabled=? AND p.deleted_at IS ?
              AND d.id=? AND d.hostname=? AND (?=1 OR (d.status='active' AND d.verified_at IS NOT NULL)))
          AND (?=1 OR NOT EXISTS(SELECT 1 FROM domains WHERE hostname=?))${approvalGuard.condition}`,
          deleting?1:0,link.status,deleting?now:null,now,id,revision,old.status,old.deleted_at,old.deleted_from_status,deleting?1:0,old.destination_url,
          ...accessValues,old.id,old.enabled,old.primary_deleted_at,old.domain_id,old.hostname,deleting?1:0,deleting?1:0,host,...approvalGuard.args),
        this.s('UPDATE public_urls SET enabled=?,deleted_at=? WHERE id=? AND changes()=1',deleting?0:1,deleting?now:null,old.id),
        ...this.effects(scope,op,link,uuidV7(now),hash,now,null,operation,true),
      ],0,[1,2,3,4,...(scope.approval?[7,6]:[6])]);
      requireCurrentOwner(scope.accessOwner);
      if(!changed){
        if(!await authorized())throw new CoreError('forbidden');
        const won=await this.replay(scope,operation,hash,now);if(won)return won;
        const latest=await this.first<{revision:number;status:string}>(`SELECT l.revision,l.status FROM links l WHERE l.id=?
          AND EXISTS(SELECT 1 FROM principals a WHERE ${accessCondition})`,id,...accessValues);
        if(!latest)throw new CoreError('not-found');
        if(latest.revision!==revision||latest.status!==old.status)throw new CoreError('stale');
        throw new CoreError('ineligible');
      }
      return link;
    }catch(error){const won=await this.replay(scope,operation,hash,now);if(won)return won;throw error;}
  }

  async transition(scope: Scope, op: 'delete' | 'restore', id: string, revision: number): Promise<LinkResult> {
    if (!Number.isSafeInteger(revision) || revision < 1 || revision === Number.MAX_SAFE_INTEGER) throw new CoreError('invalid-input');
    const now = Date.now();
    const hash = await this.digest(scope, [id,revision]);
    const replay = await this.replay(scope, op, hash, now);
    if (replay) return replay;
    const old = await this.first<{id:string; domain_id:string; normalized_slug:string; revision:number; status:string; deleted_from_status:'active'|'paused'|null}>(`SELECT p.id,p.domain_id,p.normalized_slug,l.revision,l.status,l.deleted_from_status
      FROM public_urls p JOIN links l ON l.id=p.link_id WHERE l.id=? AND p.is_primary=1`, id);
    if (!old) throw new CoreError('not-found');
    if (old.revision !== revision || (op === 'restore' ? old.status !== 'deleted' : old.status === 'deleted')) {
      const won = await this.replay(scope, op, hash, now);
      if (won) return won;
      throw new CoreError('stale');
    }
    const deleting = op === 'delete';
    const link: LinkResult = {id, publicUrlId: old.id, domainId: old.domain_id, slug: old.normalized_slug, revision: revision+1, status: deleting?'deleted':old.deleted_from_status ?? 'paused', updatedAt: now};
    try {
      const changed = await this.execute([
        this.guardKey(scope,op,now),
        this.s(`UPDATE links SET deleted_from_status=CASE WHEN ?=1 THEN status ELSE NULL END, status=?,deleted_at=?,updated_at=?,revision=revision+1
          WHERE id=? AND revision=? AND status ${deleting ? '<>' : '='} 'deleted'
          AND EXISTS (SELECT 1 FROM principals WHERE id=? AND enabled=1)
          AND EXISTS (SELECT 1 FROM public_urls p JOIN domains d ON d.id=p.domain_id WHERE p.link_id=links.id AND p.is_primary=1
            AND (?=1 OR (d.status='active' AND d.verified_at IS NOT NULL)))`,
        deleting?1:0,link.status,deleting?now:null,now,id,revision,scope.actorId,deleting?1:0),
        this.s('UPDATE public_urls SET enabled=?,deleted_at=? WHERE id=? AND changes()=1', link.status==='deleted'?0:1,deleting?now:null,old.id),
        ...this.effects(scope,op,link,uuidV7(now),hash,now,null),
      ],1,[2,3,4,5,6]);
      if (!changed) throw new CoreError('stale');
      return link;
    } catch(error) {
      const won = await this.replay(scope,op,hash,now);
      if (won) return won;
      throw error;
    }
  }
}
