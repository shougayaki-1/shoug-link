import { useState, type ReactNode } from 'react';
import Button from '@mui/material/Button';
import { Icon, IconButton } from '../../../ui/Icon.tsx';
import type { ClassificationItem, useClassificationChoices } from './useClassificationChoices.ts';

type Catalog = ReturnType<typeof useClassificationChoices>;
const name=(item:ClassificationItem)=>item.leafName ?? item.name;
function ancestors(items:ClassificationItem[], id?:string) {
  const byId=new Map(items.map(item=>[item.id,item]));const chain:ClassificationItem[]=[];const visited=new Set<string>();
  while(id&&!visited.has(id)){visited.add(id);const item=byId.get(id);if(!item)break;chain.unshift(item);id=item.parentId??undefined;}
  return chain;
}
export function FolderExplorer({ catalog, folderId, open, manage }: {
  catalog:Catalog;folderId?:string;open:(id?:string)=>void;manage:()=>void;
}) {
  const items=catalog.choices?.folders??[];const path=ancestors(items,folderId);
  const children=items.filter(item=>(item.parentId??undefined)===folderId).sort((a,b)=>name(a).localeCompare(name(b),'ja'));
  return <section className="sl-folder-explorer" aria-label="フォルダ階層">
    <div className="sl-folder-toolbar"><nav aria-label="フォルダの階層" className="sl-breadcrumb">
      <button type="button" aria-current={!folderId?'page':undefined} onClick={()=>open()}>フォルダ</button>
      {path.map((item,i)=><span key={item.id}><Icon name="right" size={16}/><button type="button" aria-current={i===path.length-1?'page':undefined} onClick={()=>open(item.id)}>{name(item)}</button></span>)}
    </nav><Button aria-label="フォルダ・タグを管理" onClick={manage} startIcon={<Icon name="plus" size={18}/>}>管理</Button></div>
    {catalog.failed?<p role="alert">フォルダを取得できません。<Button onClick={catalog.retry}>再試行</Button></p>:
      !catalog.choices?<p role="status">読み込み中…</p>:
      folderId&&!path.length?<p role="alert">フォルダが見つかりません。<Button onClick={()=>open()}>最上位に戻る</Button></p>:
      children.length?<div className="sl-folder-grid">{children.map(item=><button type="button" key={item.id} onClick={()=>open(item.id)}><Icon name="folder"/><span>{name(item)}</span><Icon name="right" size={18}/></button>)}</div>:
      <p className="sl-folder-empty">{folderId?'子フォルダはありません。':'フォルダはまだありません。'} {!folderId&&<Button onClick={manage}>フォルダを作成</Button>}</p>}
  </section>;
}

export function FolderTree({catalog, folderId, open}: {catalog:Catalog;folderId?:string;open:(id?:string)=>void}) {
  const items=catalog.choices?.folders??[];
  const [expanded,setExpanded]=useState<Record<string,boolean>>({});
  const ancestorsOfCurrent=new Set(ancestors(items,folderId).map(item=>item.id));
  function branch(parent:string|null|undefined,depth:number):ReactNode {
    // The API tree is cycle-validated; bound render depth for a very deep valid hierarchy.
    if(depth>64)return null;
    return items.filter(i=>(i.parentId??undefined)===(parent??undefined)).map(item=>{
      const hasChildren=items.some(child=>child.parentId===item.id);
      const isExpanded=expanded[item.id]??ancestorsOfCurrent.has(item.id);
      return <div key={item.id} className="sl-folder-branch"><div className="sl-folder-tree-row" style={{paddingInlineStart:Math.min(depth*12,72)}}>
        {hasChildren?<IconButton icon={isExpanded?'down':'right'} label={(isExpanded?'折りたたむ ':'展開 ')+name(item)} aria-expanded={isExpanded} onClick={()=>setExpanded(prev=>({...prev,[item.id]:!isExpanded}))}/>:<span className="sl-tree-indent"/>}
        <button type="button" title={item.name} aria-current={folderId===item.id?'page':undefined} onClick={()=>open(item.id)}><Icon name="folder"/><span>{name(item)}</span></button>
      </div>{hasChildren&&isExpanded&&branch(item.id,depth+1)}</div>;
    });
  }
  if(catalog.failed)return <button type="button" onClick={catalog.retry}>フォルダを再取得</button>;
  if(!catalog.choices)return <span role="status">読み込み中…</span>;
  return <div className="sl-tree" aria-label="フォルダツリー">{branch(undefined,0)}</div>;
}
