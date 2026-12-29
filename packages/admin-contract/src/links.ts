import { savedRules } from './rules.js';
import { z } from 'zod';

export const linkId = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
const password = z.string().min(1).max(512).refine(value => {
  const normalized = value.normalize('NFC');
  const length = Array.from(normalized).length;
  return length >= 15 && length <= 128 && !!normalized.trim() && !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value);
}).meta({ format: 'password', writeOnly: true,
  description: '15–128 Unicode code points after NFC normalization. No control characters or blank passwords.' });
export const setPasswordInput = z.strictObject({ password });
export const passwordStatus = z.strictObject({ linkId, revision: z.number().int().positive(), passwordProtected: z.boolean() });
export type SetPasswordInput = z.input<typeof setPasswordInput>;
export type PasswordStatus = z.output<typeof passwordStatus>;
const limitFields = { maxCount: z.number().int().positive(), requiresConfirmation: z.boolean() };
const validConfirmation = (value: { maxCount: number; requiresConfirmation: boolean }) =>
  value.maxCount > 1 || value.requiresConfirmation;
export const usageLimit = z.strictObject(limitFields).refine(validConfirmation);
export const setUsageInput = z.strictObject({ ...limitFields, confirmExhausted: z.literal(true).optional() })
  .refine(validConfirmation);
export const resetUsageInput = z.strictObject({ confirmReset: z.literal(true), expectedUsedCount: z.number().int().nonnegative() });
export const usageReceipt = z.strictObject({ linkId, revision: z.number().int().positive(), usageLimit: usageLimit.nullable() });
export const usageView = usageReceipt.extend({ usedCount: z.number().int().nonnegative() });
export type SetUsageInput = z.input<typeof setUsageInput>;
export type ResetUsageInput = z.input<typeof resetUsageInput>;
export type UsageView = z.output<typeof usageView>;
export type UsageReceipt = z.output<typeof usageReceipt>;

const tagSet = linkId.array().max(50).refine(ids=>new Set(ids).size===ids.length);
export const replaceTagsInput = z.strictObject({tagIds:tagSet});
const assignment = {
  folderId:linkId.nullable().optional(),
  tagIds:tagSet.optional(),
};
export const createInput = z.strictObject({
  password: password.optional(),
  usageLimit: usageLimit.optional(),
  ...assignment,
  destinationUrl:z.string().min(1).max(4096),
  domainId:linkId.optional(),
  slug:z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/i).optional(),
  title:z.string().max(512).optional(),
  description:z.string().max(4096).optional(),
});
const period = {
  startsAt: z.iso.datetime({precision:3}).nullable().optional(),
  expiresAt: z.iso.datetime({precision:3}).nullable().optional(),
};
export const updateInput = z.strictObject({
  ...assignment,
  ...period,
  isFavorite:z.boolean().optional(),
  destinationUrl:z.string().min(1).max(4096).optional(),
  title:z.string().max(512).optional(),
  description:z.string().max(4096).nullable().optional(),
  status:z.enum(['active','paused']).optional(),
}).refine(input=>Object.keys(input).length>0);
export const linkSort = z.enum(['newest','oldest','updated']);
export const listInput = z.strictObject({
  sort:linkSort.optional(),
  folderId:linkId.optional(),
  tagIds:z.string().max(369).refine(value=>{
    const ids=value.split(',');
    return ids.length<=10 && new Set(ids).size===ids.length && ids.every(id=>linkId.safeParse(id).success);
  }).optional(),
  favorite:z.enum(['true','false']).optional(),
  limit:z.string().regex(/^(?:[1-9]|[1-9][0-9]|1[0-9]{2}|200)$/).optional(),
  q:z.string().min(1).max(256).refine(value=>!/[\u0000-\u001f\u007f]/.test(value)).optional(),
  status:z.enum(['active','paused','deleted']).optional(),domainId:linkId.optional(),
  cursor:z.string().min(1).max(140).optional(),
});
export const mutationSnapshot = z.object({rules:savedRules.optional(),usageLimit: usageLimit.nullable().optional(),...assignment,...period,isFavorite:z.boolean().optional(),destinationUrl:z.url(),status:z.enum(['active','paused','deleted']),
  title:z.string(),description:z.string().nullable(),domainId:linkId,slug:z.string()});
export const link = z.strictObject({
  passwordProtected: z.literal(true).optional(),
  usageLimit: usageLimit.optional(),
  ...assignment,
  id:linkId, shortUrl:z.url(), slug:z.string(), destinationUrl:z.url(),
  status:z.enum(['active','paused','deleted']), revision:z.number().int().positive(),
  createdAt:z.iso.datetime(),
});
export const detailedLink=link.extend({...period,isFavorite:z.boolean().optional(),title:z.string(),description:z.string().nullable()});
const listedLink=detailedLink.extend({etag:z.string()});
export const linkPage=z.strictObject({items:listedLink.array().max(200),nextCursor:z.string().nullable()});

export type CreateLink = z.input<typeof createInput>;
export type UpdateLink = z.input<typeof updateInput>;
export type ListQuery = z.input<typeof listInput>;
export type LinkBody = z.output<typeof link>;
export type DetailedLinkBody = z.output<typeof detailedLink>;
export type LinkPage = z.output<typeof linkPage>;

export const versionSummary = z.strictObject({
  version:z.number().int().positive(),
  changeType:z.enum(['create','edit','delete','restore']),
  createdAt:z.iso.datetime(),
  restoredFromVersion:z.number().int().positive().nullable(),
});
export const historyPage = z.strictObject({items:versionSummary.array().max(200),nextCursor:z.string().nullable()});
export const historyDetail = versionSummary.extend({snapshot:mutationSnapshot});
export const pageQuery = listInput.pick({limit: true, cursor: true});
export const historyQuery = pageQuery;
export type LinkVersionSummary = z.output<typeof versionSummary>;
export type LinkVersionPage = z.output<typeof historyPage>;
// The API identifies the resource in the path, not in each historical snapshot.
export type LinkVersion = z.output<typeof historyDetail> & { linkId: string };
type Snapshot = LinkVersion['snapshot'];
export type VersionChange = {
  field: keyof Snapshot;
  before: Snapshot[keyof Snapshot];
  after: Snapshot[keyof Snapshot];
};

const comparisonFields = [
  'destinationUrl', 'title', 'description', 'status', 'domainId', 'slug', 'isFavorite', 'startsAt', 'expiresAt', 'folderId', 'tagIds', 'usageLimit', 'rules',
] as const satisfies readonly (keyof Snapshot)[];

/** Compare the visible settings in the requested direction, independent of timeline order. */
export function compareLinkVersions(before: LinkVersion, after: LinkVersion): VersionChange[] {
  if (!linkId.safeParse(before.linkId).success || before.linkId !== after.linkId) {
    throw new TypeError('Versions must belong to the same link');
  }
  const changes: VersionChange[] = [];
  for (const field of comparisonFields) {
    const previous = before.snapshot[field];
    const next = after.snapshot[field];
    if (field === 'usageLimit' && (previous === undefined || next === undefined || JSON.stringify(previous) === JSON.stringify(next))) continue;
    // Omitted settings in an older schema do not represent a removal.
    if ((field==='folderId'||field==='tagIds'||field==='rules') && (previous===undefined || next===undefined)) continue;
    if (field==='rules' && JSON.stringify(previous)===JSON.stringify(next)) continue;
    if (field==='tagIds' && Array.isArray(previous) && Array.isArray(next) &&
        previous.length===next.length && previous.every(id=>next.some(value=>value===id))) continue;
    if (previous !== next) changes.push({ field, before: previous, after: next });
  }
  return changes;
}

const classification = z.strictObject({id:linkId,name:z.string().min(1)});
export const folder = classification.extend({parentId:linkId.nullable(),sortOrder:z.number().int()});
export const tag = classification.extend({color:z.string().nullable()});
export const folderPage = z.strictObject({items:folder.array().max(200),nextCursor:z.string().nullable()});
export const tagPage = z.strictObject({items:tag.array().max(200),nextCursor:z.string().nullable()});

const classificationName = z.string().min(1).max(128).regex(/^[^\u0000-\u001f\u007f-\u009f]+$/)
  .refine(name => name.trim().length > 0 && !/[\ud800-\udfff]/u.test(name));
export const createFolderInput = z.strictObject({name:classificationName,parentId:linkId.nullable().optional()});
export const createTagInput = z.strictObject({
  name:classificationName,color:z.string().regex(/^#[a-fA-F0-9]{6}$/).nullable().optional(),
});

const publicHostname = z.string().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/)
  .refine(value=>URL.canParse('https://'+value) && new URL('https://'+value).hostname===value);
// A short link is one canonical public URL. Never display a response
// that appends additional paths, query data, a fragment or a port.
export function isPublicShortUrl(value:{slug:string;shortUrl:string}) {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value.slug) || !URL.canParse(value.shortUrl)) return false;
  const host=new URL(value.shortUrl).hostname;
  return publicHostname.safeParse(host).success && value.shortUrl==='https://'+host+'/'+value.slug;
}

// Match pasted addresses like a redirect GET. Only fold ASCII input. Keep
// isPublicShortUrl strict for API responses and do not normalize extra paths.
export function primaryUrlForLookup(input:string) {
  if (input.length > 326 || /[^\x21-\x7e]/.test(input)) return;
  const shortUrl = input.toLowerCase();
  if (!shortUrl.startsWith('https://')) return;
  const slug = shortUrl.slice(shortUrl.lastIndexOf('/') + 1);
  if (isPublicShortUrl({shortUrl,slug})) return {shortUrl,slug};
}

export const publicDomain = z.strictObject({id:linkId,hostname:publicHostname,isDefault:z.boolean()});
export const domainPage = z.strictObject({items:publicDomain.array().max(200),nextCursor:pageQuery.shape.cursor.unwrap().nullable()});
export const createAliasInput = z.strictObject({domainId:linkId,slug:createInput.shape.slug.unwrap()});
export const updateAliasInput = z.strictObject({enabled:z.boolean()});
export const linkAlias = z.strictObject({
  id:linkId, domainId:linkId, slug:z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  shortUrl:z.url().max(326), enabled:z.boolean(), createdAt:z.iso.datetime(), deletedAt:z.iso.datetime().nullable(),
}).refine(alias=>{
  if (alias.deletedAt!==null && alias.enabled) return false;
  return isPublicShortUrl(alias);
});
const aliasOwner = {linkId,revision:z.number().int().positive()};
export const aliasPage = z.strictObject({...aliasOwner,items:linkAlias.array().max(200),nextCursor:pageQuery.shape.cursor.unwrap().nullable()});
export const aliasReceipt = z.strictObject({...aliasOwner,alias:linkAlias});
export type LinkAlias = z.output<typeof linkAlias>;
export type PublicDomain = z.output<typeof publicDomain>;
export type CreateAlias = z.input<typeof createAliasInput>;
export type UpdateAlias = z.input<typeof updateAliasInput>;

export const updateFolderInput = createFolderInput.partial().refine(value=>Object.keys(value).length>0);
export const updateTagInput = createTagInput.partial().refine(value=>Object.keys(value).length>0);
export const classificationReceipt = z.strictObject({id:linkId});
