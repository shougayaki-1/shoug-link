import type { UpdateLink } from '@shoug-link/admin-contract/links';
import type { ListItem } from './model.ts';

export type Action = 'pause'|'resume'|'trash'|'move'|'add'|'remove'|'expiry'|'clearExpiry';
export type Plan = {item:ListItem} & (
  | {state:'ready'; patch:UpdateLink|undefined}
  | {state:'unchanged'|'unavailable'|'full'|'invalidPeriod'}
);

// Each link has its own before-image and ETag. A tag addition never replaces
// tags with another row's selection or a missing list value.
export function planChange(item:ListItem,action:Action,value:string):Plan {
  if (item.status==='deleted') return {item,state:'unavailable'};
  if (action==='trash') return {item,state:'ready',patch:undefined};
  if (action==='pause') return item.status==='active'
    ? {item,state:'ready',patch:{status:'paused'}} : {item,state:'unchanged'};
  if (action==='resume') {
    if (item.status!=='paused') return {item,state:'unchanged'};
    if (item.startsAt===undefined || item.expiresAt===undefined) return {item,state:'unavailable'};
    return {item,state:'ready',patch:{status:'active'}};
  }
  if (action==='expiry' || action==='clearExpiry') {
    if (item.startsAt===undefined || item.expiresAt===undefined) return {item,state:'unavailable'};
    const expiresAt=action==='clearExpiry' ? null : value;
    if (expiresAt!==null && (!Number.isFinite(Date.parse(expiresAt)) ||
        new Date(expiresAt).toISOString()!==expiresAt || (item.startsAt && item.startsAt>=expiresAt))) {
      return {item,state:'invalidPeriod'};
    }
    return item.expiresAt===expiresAt ? {item,state:'unchanged'} : {item,state:'ready',patch:{expiresAt}};
  }
  const id=value;
  if (!id) return {item,state:'unavailable'};
  if (action==='move') {
    if (item.folderId===undefined) return {item,state:'unavailable'};
    const folderId=id==='none' ? null : id;
    return item.folderId===folderId ? {item,state:'unchanged'} : {item,state:'ready',patch:{folderId}};
  }
  const tags=item.tagIds;
  if (!tags) return {item,state:'unavailable'};
  const add=action==='add';
  if (tags.includes(id)===add) return {item,state:'unchanged'};
  if (add && tags.length>=50) return {item,state:'full'};
  const tagIds=add ? [...tags,id].sort() : tags.filter(tag=>tag!==id);
  return {item,state:'ready',patch:{tagIds}};
}
