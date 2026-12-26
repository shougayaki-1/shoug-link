export type AliasChange =
  | {action:'create'; domainId:string; slug:string}
  | {action:'edit'; aliasId:string; enabled:boolean}
  | {action:'delete'; aliasId:string};

export const aliasPermissions = {
  'admin-v1-alias-create':'links:create',
  'admin-v1-alias-edit':'links:update',
  'admin-v1-alias-delete':'links:delete',
} as const;

// A link owns a bounded set of live reservations. Retired reservations remain
// immutable and unique indefinitely, but are not copied into every new version.
export const MAX_ALIASES = 200;
export const SNAPSHOT_ALIASES = `(SELECT json_group_array(json_object(
  'id',id,'domainId',domain_id,'slug',normalized_slug,'enabled',enabled))
  FROM (SELECT id,domain_id,normalized_slug,enabled FROM public_urls
    WHERE link_id=l.id AND is_primary=0 AND deleted_at IS NULL ORDER BY id))`;

export function isPublicHostname(value:string) {
  return value.length<=253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value)
    && URL.canParse('https://'+value) && new URL('https://'+value).hostname===value;
}
