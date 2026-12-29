// Test-only Raycast controls. No native module, session or system clipboard.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';

export const run = async action => {
  window.calls.push(action);
  const reply = window.replies.shift();
  if (!reply) throw Error('Unexpected operation');
  if (reply.hold) await new Promise(resolve=>{window.release=resolve;});
  return reply;
};
export const Clipboard = {copy:async text=>{window.copies.push(text);}};
export const Toast = {Style:{Failure:'failure'}};
export const showToast = async ({title})=>{window.notice=title;};
export const showHUD = async title=>{window.notice=title;};
export const ActionPanel = ({children})=><div>{children}</div>;
export const Action = ({title,onAction})=>
  <button ref={node=>{if (node) node.invoke=onAction;}} onClick={onAction}>{title}</button>;
Action.Push = ({title,target})=>{
  const [open,setOpen] = useState(false);
  return open ? <article>{target}</article> : <button onClick={()=>setOpen(true)}>{title}</button>;
};
export const Form = ({children,actions})=><div>{children}{actions}</div>;
Form.Description = ({title,text})=><p>{title} {text}</p>;
export const Detail = ()=>{ throw Error('Unexpected access operation'); };
export const List = ({children,searchText,onSearchTextChange})=><main>
  <input type="search" value={searchText} onChange={event=>onSearchTextChange(event.target.value)}/>
  {children}
</main>;
List.EmptyView = ({title,actions})=><div>{title}{actions}</div>;
List.Item = ({title,subtitle,accessories,actions})=><section aria-label={title.value}>
  <h2>{title.value}</h2><span>{subtitle.value}</span>
  {accessories.map(({text})=><small key={text}>{text}</small>)}{actions}
</section>;
window.calls=[]; window.copies=[];
window.renderSearch = Search=>createRoot(document.getElementById('app')).render(<Search favorites execute={run}/>);
