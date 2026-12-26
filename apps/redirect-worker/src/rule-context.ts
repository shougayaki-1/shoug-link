import type { RuleContext } from '@shoug-link/admin-contract/rules';

function language(header:string) {
  let best=0;
  let selected:string|undefined;
  // Resolve one primary language by descending preference and then header order.
  for (const entry of header.slice(0,512).split(',')) {
    const match=/^\s*([a-z]{2,3})(?:-[a-z0-9]{1,8})*\s*(?:;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/i.exec(entry);
    if (!match) continue;
    const weight=Number(match[2]??1);
    if (weight>best) {selected=match[1]!.toLowerCase();best=weight;}
  }
  return selected;
}

// One fresh sample per access. Neither identity nor a cookie participates.
function randomBucket() {
  const bytes=new Uint8Array(1);
  do { crypto.getRandomValues(bytes); } while (bytes[0]!>=200);
  return bytes[0]!%100;
}

export function requestContext(request:Request & {cf?:{country?:string|null;regionCode?:string|null}},
                               now:number):RuleContext {
  const agent=(request.headers.get('user-agent')??'').slice(0,512);
  const os=/iPhone|iPad|iPod/i.test(agent)?'ios'
    :/Android/i.test(agent)?'android':/Windows NT/i.test(agent)?'windows'
    :/Mac OS X/i.test(agent)?'macos':/Linux/i.test(agent)?'linux':undefined;
  const device=/iPad|Tablet/i.test(agent)?'tablet'
    :/Mobile|iPhone|iPod/i.test(agent)?'mobile'
    :os==='android'?'tablet':os && /Safari|Chrome|Firefox|Edg\//i.test(agent)?'desktop':undefined;
  const geo=request.cf;
  const country=geo?.country && /^[A-Z]{2}$/.test(geo.country) && geo.country!=='XX'?geo.country:undefined;
  const region=country && geo?.regionCode && /^[A-Z0-9]{1,3}$/.test(geo.regionCode)
    ?country+'-'+geo.regionCode:undefined;
  const url=new URL(request.url);
  // Never match a truncated query. A duplicate key past the cap would make
  // what looks like a single exact value ambiguous.
  const query:RuleContext['query']=url.search.length<=4096 && url.searchParams.size<=32?[]:undefined;
  if (query) url.searchParams.forEach((value,key)=>query.push({key,value}));
  return {os,device,country,region,language:language(request.headers.get('accept-language')??''),
    instant:new Date(now).toISOString(),query,bucket:randomBucket()};
}
