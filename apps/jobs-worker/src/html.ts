export type Metadata={title:string|null;description:string|null;siteName:string|null};

// Minimal Workers HTMLRewriter surface. The host parser handles tags and
// streaming text chunks. No HTML is returned, executed or written to D1.
interface Rewriter {
  on(selector:string,handler:{
    element?:(element:{getAttribute(name:string):string|null})=>void;
    text?:(chunk:{text:string})=>void;
  }):Rewriter;
  transform(response:Response):Response;
}
declare const HTMLRewriter:{new():Rewriter};

function clean(value:string|undefined,limit:number) {
  if (!value) return null;
  const plain=value.replace(/&(?:amp|lt|gt|quot|apos|nbsp|#x[a-f0-9]{1,6}|#[0-9]{1,7});/gi,entity=>{
    const named:Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
    const key=entity.slice(1,-1).toLowerCase();
    if (named[key]) return named[key];
    const n=key.startsWith('#x') ? parseInt(key.slice(2),16) : Number(key.slice(1));
    return n<=0x10ffff && !(n>=0xd800 && n<=0xdfff) ? String.fromCodePoint(n) : ' ';
  }).replace(/[<>\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/gu,' ').trim();
  return Array.from(plain).slice(0,limit).join('').trim() || null;
}

export async function extractHtml(html:string):Promise<Metadata> {
  const meta=new Map<string,string>();
  let title='';
  const parser=new HTMLRewriter()
    .on('head > title',{text(chunk) {if (title.length<4096) title+=chunk.text;}})
    .on('head > meta',{element(element) {
      const key=(element.getAttribute('property') ?? element.getAttribute('name'))?.trim().toLowerCase();
      if (!key || !['og:title','og:description','og:site_name','description'].includes(key)) return;
      const value=element.getAttribute('content')?.trim();
      if (value && !meta.has(key)) meta.set(key,value);
    }});
  // Consume the transformed stream so all callbacks have completed.
  await parser.transform(new Response(html,{headers:{'content-type':'text/html; charset=utf-8'}})).arrayBuffer();
  return {
    title:clean(meta.get('og:title'),512) ?? clean(title,512),
    description:clean(meta.get('og:description'),4096) ?? clean(meta.get('description'),4096),
    siteName:clean(meta.get('og:site_name'),256),
  };
}
