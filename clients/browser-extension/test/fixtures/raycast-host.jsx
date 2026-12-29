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
ActionPanel.Section = ({title,children})=><section aria-label={title}>{children}</section>;
export const Action = ({title,onAction})=>
  <button ref={node=>{if (node) node.invoke=onAction;}} onClick={onAction}>{title}</button>;
Action.Push = ({title,target})=>{
  const [open,setOpen] = useState(false);
  return open ? <article>{target}</article> : <button onClick={()=>setOpen(true)}>{title}</button>;
};
export const Form = ({children,actions})=><div>{children}{actions}</div>;
Form.Description = ({title,text})=><p>{title} {text}</p>;
Form.TextField = ({id,title,onChange,value,storeValue})=>{
  if (storeValue!==false) throw Error('The host must not store fields');
  return <label>{title}<input id={id} value={value} onChange={event=>onChange(event.target.value)} /></label>;
};
Action.SubmitForm = ({title,onSubmit})=>{
  const submit=()=>onSubmit(Object.fromEntries([...document.querySelectorAll('input[id]')].map(el=>[el.id,el.value])));
  return <Action title={title} onAction={submit}/>;
};
Action.CopyToClipboard = ({title,content})=><Action title={title} onAction={()=>Clipboard.copy(content)} />;
export const Detail = ({isLoading})=>{
  if (!window.expectStatus || !isLoading) throw Error('Unexpected access operation');
  return null;
};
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
window.renderCreate = Create=>createRoot(document.getElementById('app')).render(<Create clipboard={false}/>);
