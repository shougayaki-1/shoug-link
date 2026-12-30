import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { build } from 'vite';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// Real presentation tree, fixed synthetic state. All adapters stay unused.
const built = await build({configFile:false,envFile:false,logLevel:'error',publicDir:false,
  define:{'process.env.NODE_ENV':'"production"'},
  build:{write:false,minify:false,lib:{entry:resolve('entrypoints/popup/LinkSearch.tsx'),formats:['es'],fileName:'search-view'},
    rollupOptions:{external:['react','react/jsx-runtime']}},
});
const code=[built].flat()[0].output.find(entry=>entry.type==='chunk').code;
// Resolve the bundled view's two React imports to the same installed copy.
const resolvedCode = code.replace(/(['"])(react(?:\/jsx-runtime)?)\1/g, (_all, _quote, specifier)=>JSON.stringify(import.meta.resolve(specifier)));
const {LinkSearch,recent}=await import('data:text/javascript;base64,'+Buffer.from(resolvedCode).toString('base64'));
function render(search){return renderToStaticMarkup(React.createElement(LinkSearch,{
  search,update:()=>assert.fail('render must not submit'), send:()=>assert.fail('render must not communicate'),
}));}

test('popup distinguishes unsubmitted input and offers one-step reset only for non-default conditions',()=>{
  assert.doesNotMatch(render(recent),/条件を解除して最近のリンクへ|検索すると現在の条件/);
  const pending=render({query:'合成資料',favorites:true,trail:[],submitted:false});
  assert.match(pending,/検索すると現在の条件の結果を表示します/);
  assert.match(pending,/type="button">条件を解除して最近のリンクへ/);
  assert.match(pending,/type="search"/);
  assert.match(pending,/value="合成資料"/);
  assert.doesNotMatch(pending,/短縮URLをコピーしました|該当するリンクはありません/);
  const filtered=render({query:'',favorites:true,trail:['page-two'],submitted:true});
  assert.match(filtered,/条件を解除して最近のリンクへ/);
  assert.match(filtered,/検索中/);
  assert.match(filtered,/お気に入りのみ/);
});

// Directly invoke the real stateless rendering event handler with a fixed
// snapshot; no browser is needed to prove this is a single UI transition.
function resetFromTree(tree){
  if(!tree || typeof tree!=='object')return null;
  if(tree.type==='button' && tree.props.children==='条件を解除して最近のリンクへ')return tree.props.onClick;
  for(const child of React.Children.toArray(tree.props?.children)){
    const found=resetFromTree(child);if(found)return found;
  }
  return null;
}
// React's effects never run during static rendering. A tiny wrapper calls the
// captured component as a render function to inspect its element tree, then
// returns that same tree for SSR, preserving the regular hooks dispatcher.
test('reset clears submitted and unsubmitted conditions and stale page cursors without a write',()=>{
  for(const state of [
    {query:'合成資料',favorites:true,trail:['page-two'],primary:true,submitted:true},
    {query:'合成資料',favorites:false,trail:[],submitted:false},
    {query:'',favorites:true,trail:[],submitted:true},
  ]){
    const changes=[];
    let reset;
    function Harness(){
      const tree=LinkSearch({search:state,update:value=>changes.push(value),send:()=>assert.fail('render/event must not send I/O')});
      reset=resetFromTree(tree);
      return tree;
    }
    renderToStaticMarkup(React.createElement(Harness));
    assert.equal(typeof reset,'function');
    reset();
    assert.deepEqual(changes,[recent]);
    assert.notEqual(changes[0],recent); // new in-memory submission identity
  }
});
