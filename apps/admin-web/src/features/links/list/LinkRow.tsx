import { useId, type KeyboardEvent } from 'react';
import { Icon, IconButton } from '../../../ui/Icon.tsx';
import { Panel } from '../../../ui/Panel.tsx';
import { linkName, type ListItem } from './model.ts';
import { PublicationNotice, PublicationStatus, usePublicationWarning } from './PublicationStatus.tsx';

type Actions = {
  item: ListItem;
  copy: () => void;
  favorite: () => void;
  starring: boolean;
  open: (button: HTMLElement) => void;
};

// Keep ordinary Tab stops for independent actions, and let keyboard users
// move down the names without traversing every star, copy and menu button.
function moveBetweenRows(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  const row = event.currentTarget.closest('li');
  if (!row) return;
  const target = event.key === 'ArrowDown' ? row.nextElementSibling
    : event.key === 'ArrowUp' ? row.previousElementSibling
    : event.key === 'Home' ? row.parentElement?.firstElementChild
    : event.key === 'End' ? row.parentElement?.lastElementChild : undefined;
  if (target) {
    event.preventDefault();
    target.querySelector<HTMLButtonElement>('.sl-row-main')?.focus();
  }
}

export function LinkRow({ item, copy, open, favorite, starring, focused, selecting, checked, toggle, menu }: Actions & {
  focused: boolean;
  selecting: boolean;
  checked: boolean;
  toggle: () => void;
  menu: (anchor: HTMLElement) => void;
}) {
  const name = linkName(item);
  return <li id={'row-' + item.id} className="sl-row" data-focused={focused} data-checked={checked}>
    <label className="sl-mark">
      <Icon name="link" />
      <input type="checkbox" aria-label={item.shortUrl + ' を選択'} checked={checked} onChange={toggle} />
    </label>
    <button type="button" className="sl-row-main" aria-describedby={'status-' + item.id} aria-current={focused ? 'true' : undefined}
      aria-keyshortcuts="ArrowDown ArrowUp Home End" onKeyDown={moveBetweenRows}
      aria-label={selecting ? name + (checked ? ' の選択を解除' : ' を選択') : name + ' の詳細（' + item.shortUrl + '）'}
      onClick={event => selecting ? toggle() : open(event.currentTarget)}>
      <span className="sl-row-name">
        <bdi>{name}</bdi>
        <PublicationStatus item={item} compact id={'status-' + item.id} />
      </span>
      <span dir="ltr" title={item.shortUrl}>{item.shortUrl.slice('https://'.length)}</span>
    </button>
    {import.meta.env.VITE_WEB_API_ENABLED === 'true' && item.status !== 'deleted' &&
      <IconButton icon="star" filled={item.isFavorite} className="sl-star sl-desktop" aria-pressed={!!item.isFavorite}
        label={item.shortUrl + (item.isFavorite ? ' をお気に入りから解除' : ' をお気に入りに追加')}
        onClick={favorite} disabled={starring} />}
    <IconButton icon="copy" label={item.shortUrl + ' をコピー'} aria-describedby={'status-' + item.id} onClick={copy} />
    <IconButton icon="more" label={item.shortUrl + ' の操作'} aria-haspopup="dialog"
      aria-describedby={'status-' + item.id} onClick={event => menu(event.currentTarget)} />
  </li>;
}

export function RowActions({ item, anchor, close, copy, qr, favorite, starring, open, trash, restore }: Actions & {
  anchor: HTMLElement; close: () => void; qr: () => void; trash: () => void; restore: () => void;
}) {
  const enabled = import.meta.env.VITE_WEB_API_ENABLED === 'true';
  const deleted = item.status === 'deleted';
  const warning = usePublicationWarning(item);
  const notice = useId();
  function run(action: () => void) { close(); action(); }
  return <Panel title={linkName(item)} subtitle={item.shortUrl} close={close} anchor={anchor}>
    <div className="sl-commands">
      <PublicationNotice id={notice} warning={warning} />
      {deleted && enabled && <button type="button" onClick={() => run(restore)}><Icon name="restore" />復元</button>}
      <button type="button" aria-describedby={warning ? notice : undefined} onClick={() => run(copy)}><Icon name="copy" />コピー</button>
      {!deleted && <button type="button" aria-describedby={warning ? notice : undefined} onClick={() => run(qr)}><Icon name="qr" />QRコード</button>}
      {enabled && !deleted &&
        <button type="button" onClick={() => run(favorite)} disabled={starring}>
          <Icon name="star" filled={item.isFavorite} />{item.isFavorite ? 'お気に入りから解除' : 'お気に入りに追加'}
        </button>}
      <button type="button" onClick={() => run(() => open(anchor))}>
        <Icon name={deleted || !enabled ? 'link' : 'edit'} />{deleted || !enabled ? '詳細' : '編集'}
      </button>
      {enabled && !deleted && <>
        <hr />
        <button type="button" className="sl-danger" onClick={() => run(trash)}><Icon name="trash" />ごみ箱に移動</button>
      </>}
    </div>
  </Panel>;
}
