import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { renderSVG } from 'uqr';
import type { Item } from '@shoug-link/quick-links';
import { period, periodLabel, watchPeriods } from '@shoug-link/quick-links/input';

function QR({value,message}: {value:string;message:string}) {
  const image = useRef<HTMLImageElement>(null);
  // A copy notice above the code can push its bottom edge out of the popup.
  useLayoutEffect(()=>{ image.current?.scrollIntoView({block:'nearest'}); },[message]);
  try {
    const svg = renderSVG(value,{ecc:'M',border:4});
    return <img ref={image} className="qr" alt="短縮URLのQRコード" src={'data:image/svg+xml,' + encodeURIComponent(svg)} />;
  } catch { return <p role="alert">QRコードを生成できませんでした。</p>; }
}

function Name({item}: {item:Item}) {
  const title = item.title.trim();
  return <>
    {title.length > 32 ? <details>
      <summary><bdi>{title}</bdi><small>名前の全文</small></summary>
      <bdi>{title}</bdi>
    </details> : title && <bdi>{title}</bdi>}
    <small>{item.favorite && '★ お気に入り ・ '}<bdi>{item.site}</bdi></small>
  </>;
}

export function LinkActions({url,item}: {url:string;item?:Item}) {
  const [message,notify] = useState('');
  const [show,setShow] = useState(false);
  const [confirmed,setConfirmed] = useState(false);
  const [,repaint] = useState(0);
  const text = useRef<HTMLElement>(null);
  useEffect(()=>item && watchPeriods([item],()=>repaint(n=>n+1)),[item]);
  const now = Date.now();
  const state = item && period(item,now);
  const label = item && periodLabel(item,now);

  function allowed() {
    // Also check at activation, in case the browser suspended the expiry timer.
    if (!item || period(item) === state) return true;
    repaint(n=>n+1);
    return false;
  }
  async function copy() {
    if (!allowed()) return;
    try { await navigator.clipboard.writeText(url); notify('短縮URLをコピーしました。'); }
    catch {
      if (text.current) window.getSelection()?.selectAllChildren(text.current);
      notify('コピーできません。短縮URLを手動でコピーしてください。');
    }
  }
  return <>
    <bdi ref={text} className="url" dir="ltr">{url}</bdi>
    {item && <Name item={item} />}
    {label && <strong className="period" role="status">{label}</strong>}
    {state === 'expired' ? <p>このリンクの公開期間は終了しました。</p>
      : state === 'scheduled' && !confirmed
        ? <button type="button" onClick={()=>allowed() && setConfirmed(true)}>開始前のURLを使う</button>
        : <>
          <div className="row">
            <button type="button" onClick={copy}>コピー</button>
            <button type="button" aria-expanded={show} onClick={()=>allowed() && setShow(!show)}>QRコード{show?'を閉じる':''}</button>
          </div>
          <div role="status">{message}</div>
          {show && <QR value={url} message={message} />}
        </>}
  </>;
}
