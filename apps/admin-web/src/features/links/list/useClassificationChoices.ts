import { createContext, useContext, useEffect, useState } from 'react';
import { folderPage, tagPage } from '@shoug-link/admin-contract/links';

export type ClassificationItem = {id:string;name:string;parentId?:string|null;leafName?:string};
type Item = ClassificationItem;
type Choices = { folders: Item[]; tags: Item[] };
export type TagStatus = 'deferred' | 'loading' | 'failed' | 'ready';

// One in-memory signal per workspace. Changing options must never reset the
// edited link, the current selections, or a pending operation's retry key.
export const ClassificationRevision = createContext(0);

async function load(resource:'folders'|'tags', signal:AbortSignal) {
  const items:Item[]=[];
  let cursor:string|null=null;
  do {
    const params=new URLSearchParams({limit:'200'});
    if (cursor) params.set('cursor',cursor);
    const response=await fetch('/internal/api/'+resource+'?'+params,{
      headers:{'X-Shoug-Web':'1'},credentials:'same-origin',mode:'same-origin',
      redirect:'error',referrerPolicy:'no-referrer',cache:'no-store',signal,
    });
    if (response.status!==200 || response.headers.get('content-type')?.split(';')[0]!=='application/json') throw Error();
    const page=(resource==='folders'?folderPage:tagPage).parse(await response.json());
    for (const item of page.items) {
      if (item.id<=(items.at(-1)?.id??'')) throw Error();
      items.push(item);
    }
    cursor=page.nextCursor;
    if (cursor && (!page.items.length || cursor!==resource+'.'+items.at(-1)?.id)) throw Error();
  } while (cursor);
  return items;
}

function folderPaths(items:Item[]) {
  const byId=new Map(items.map(item=>[item.id,item]));
  return items.map(item=>{
    const names=[item.name];
    const visited=new Set([item.id]);
    let parent=item.parentId;
    while (parent) {
      const folder=byId.get(parent);
      if (!folder || visited.has(parent)) throw Error();
      visited.add(parent);
      names.unshift(folder.name);
      parent=folder.parentId;
    }
    return {...item,leafName:item.name,name:names.join(' / ')};
  }).sort((a,b)=>a.name.localeCompare(b.name,'ja'));
}

// The full-width navigation needs only folders. Fetch tags when a picker
// opens and keep results in the owning component, never in shared storage.
function useChoices(open: boolean, resource: 'folders'|'tags'|'both') {
  const revision = useContext(ClassificationRevision);
  const [attempt,retry]=useState(0);
  const [loaded, setLoaded] = useState<{ revision: number; choices: Choices }>();
  const choices = loaded?.revision === revision ? loaded.choices : undefined;
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    if (!open || choices) return;
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]);
    setFailed(false);
    Promise.all([resource === 'tags' ? [] : load('folders',signal),
      resource === 'folders' ? [] : load('tags',signal)]).then(([folders,tags])=>{
      if (!signal.aborted) setLoaded({ revision, choices: { folders:folderPaths(folders), tags } });
    }).catch(()=>{if (!controller.signal.aborted) setFailed(true);});
    return ()=>controller.abort();
  },[open,choices,attempt,resource,revision]);
  return {
    choices, failed, revision, retry: () => retry(n => n + 1),
    invalidate: () => { setLoaded(undefined); retry(n => n + 1); },
  };
}

export function useClassificationChoices(open: boolean, withTags = true) {
  return useChoices(open, withTags ? 'both' : 'folders');
}

// The folder selector remains usable while the separate tag pages load.
// After a catalog edit, recheck a pending assignment even if the user
// never opened the tags. Nothing survives a change of detail editor.
export function useDetailChoices(enabled: boolean, requested: boolean, changed: boolean) {
  const folders = useChoices(enabled, 'folders');
  const [initial] = useState(folders.revision);
  const needed = requested || (changed && folders.revision !== initial);
  const tags = useChoices(enabled && needed, 'tags');
  const tagStatus: TagStatus = !needed ? 'deferred' : tags.choices ? 'ready' : tags.failed ? 'failed' : 'loading';
  return {
    ...folders, tagStatus,
    choices: folders.choices && { folders: folders.choices.folders, tags: tags.choices?.tags ?? [] },
    retry: () => { folders.retry(); tags.retry(); },
  };
}
