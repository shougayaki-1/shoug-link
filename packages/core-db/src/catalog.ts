// Fields that determine the public classification representation. Old rows
// (including tags without an updated_at) need no backfill or synthetic version.
export type CatalogItem =
  | {id:string; name:string; parentId:string|null; sortOrder:number}
  | {id:string; name:string; color:string|null};
export type CatalogRequest =
  | {resource:'folders'; patch:{name?:string; parentId?:string|null}|null}
  | {resource:'tags'; patch:{name?:string; color?:string|null}|null};

export async function catalogTag(item:CatalogItem) {
  const values='parentId' in item
    ? ['folders',item.id,item.name,item.parentId,item.sortOrder]
    : ['tags',item.id,item.name,item.color];
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(values)));
  return '"sl-class-'+Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('')+'"';
}

export const catalogAccess = `a.id=? AND a.enabled=1 AND a.type='owner' AND a.external_issuer=? AND a.external_subject=?
  AND CAST(strftime('%s','now') AS INTEGER) < ?
  AND EXISTS(SELECT 1 FROM principal_permissions WHERE principal_id=a.id AND permission=?)
  AND EXISTS(SELECT 1 FROM principal_permissions WHERE principal_id=a.id AND permission='links:read')`;

// Start from the proposed parent. UNION also terminates for corrupt ancestor
// chains. Keep the migration's cycle trigger as the independent final check.
export const validParent = `(? IS NULL OR (
  EXISTS(SELECT 1 FROM folders WHERE id=?) AND NOT EXISTS(
    WITH RECURSIVE ancestors(id) AS (
      SELECT ? UNION SELECT f.parent_id FROM folders f JOIN ancestors p ON f.id=p.id
    ) SELECT 1 FROM ancestors WHERE id=?
  )))`;
