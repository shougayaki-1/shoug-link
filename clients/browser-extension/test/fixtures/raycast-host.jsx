// Test-only Raycast controls. No native module, session or system clipboard.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { raycastQuickLinks } from '@shoug-link/quick-links';
import { origin, profile, raycastRedirect } from '@shoug-link/quick-links/profile';

export const run = async action => {
  window.calls.push(action);
  const reply = window.replies.shift();
  if (!reply) throw Error('Unexpected operation');
  if (reply.hold) await new Promise(resolve=>{window.release=resolve;});
  return reply;
};
// Exercise the real read-only method through a synthetic in-memory transport.
// Keep held responses alive even after pop, so the view has to discard them.
const issuer='https://synthetic.cloudflareaccess.com';
const metadata=profile('raycast',JSON.stringify({issuer,clientId:'synthetic',resource:origin,redirectUri:raycastRedirect,
  authorizationEndpoint:issuer+'/authorize',tokenEndpoint:issuer+'/token'}));
run.report=raycastQuickLinks(metadata,{
  load:async()=>({accessToken:'synthetic',expiresAt:Date.now()+60000}),
},()=>{throw Error('Unexpected authorization');},async request=>{
  const url=new URL(request.url);
  const reply=await run({method:request.method,path:url.pathname+url.search});
  if (request.signal.aborted) window.aborted=true;
  if (reply.status) return new Response('private details',{status:reply.status});
  return Response.json(reply.body);
}).report;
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
  return open ? <article>{target}<button onClick={()=>setOpen(false)}>戻る</button></article>
    : <button onClick={()=>setOpen(true)}>{title}</button>;
};
export const Form = ({children,actions})=><div>{children}{actions}</div>;
Form.Description = ({title,text})=><p>{title} {text}</p>;
Form.TextField = ({id,title,onChange,value,storeValue,error})=>{
  if (storeValue!==false) throw Error('The host must not store fields');
  return <><label>{title}<input id={id} value={value} aria-invalid={!!error}
    aria-describedby={error ? id+'-error' : undefined} onChange={event=>onChange(event.target.value)} /></label>
    {error && <p id={id+'-error'} role="alert">{error}</p>}</>;
};
Action.SubmitForm = ({title,onSubmit})=>{
  const submit=()=>onSubmit(Object.fromEntries([...document.querySelectorAll('input[id]')].map(el=>[el.id,el.value])));
  return <Action title={title} onAction={submit}/>;
};
Action.CopyToClipboard = ({title,content})=><Action title={title} onAction={()=>Clipboard.copy(content)} />;
export const Detail = ({markdown,actions})=>{
  if (!window.expectStatus) throw Error('Unexpected access operation');
  return <div role="status">{markdown}{actions}</div>;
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
window.renderSearch = (Search,favorites=true)=>createRoot(document.getElementById('app')).render(<Search favorites={favorites} execute={run}/>);
window.renderCreate = Create=>createRoot(document.getElementById('app')).render(<Create clipboard={false}/>);
