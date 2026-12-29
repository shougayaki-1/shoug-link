import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Icon, type IconName } from '../../../ui/Icon.tsx';
import { Panel } from '../../../ui/Panel.tsx';
import type { ListQuery } from './model.ts';

type Command = { label: string; icon: IconName; run: () => void; keys?: '/' | 'n' | 'gl' | 'ga' };
type Actions = {
  modal: boolean;
  focusDetail: () => void;
  search: () => void;
  create?: () => void;
  navigate: (query: ListQuery) => void;
  manage: () => void;
  importLinks?: () => void;
};
const preference = 'shoug-link-letter-keys';
const analytics = import.meta.env.VITE_WEB_API_ENABLED === 'true' && import.meta.env.VITE_ANALYTICS_ENABLED === 'true';

function letterKeysEnabled() {
  try { return localStorage.getItem(preference) !== 'off'; }
  catch { return false; }
}

function Commands({ actions, letters, toggle, close }: {
  actions: Command[]; letters: boolean; toggle: () => void; close: () => void;
}) {
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const options = useRef<HTMLDivElement>(null);
  const matches = actions.filter(action => action.label.toLowerCase().includes(query.trim().toLowerCase()));

  function choose(action: Command) {
    close();
    action.run();
  }

  function move(event: ReactKeyboardEvent) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
        event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (event.key === 'Enter' && event.target === input.current) {
      event.preventDefault();
      if (!event.repeat && matches[0]) choose(matches[0]);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const buttons = options.current?.querySelectorAll('button');
    if (!buttons?.length) return;
    const stops = [input.current, ...buttons];
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const current = stops.findIndex(el => el === event.target);
    event.preventDefault();
    stops[(current + step + stops.length) % stops.length]?.focus();
  }

  return <Panel title="操作メニュー" close={close}>
    <div className="sl-palette">
      <div onKeyDown={move}>
        <label className="sl-command-query">
          <Icon name="search" size={20} />
          <input autoFocus autoComplete="off" spellCheck={false} ref={input}
            aria-label="操作を絞り込む" placeholder="操作を絞り込む" value={query}
            onChange={event => setQuery(event.target.value)} />
        </label>
        <div className="sl-commands" ref={options}>
          {matches.map(action => <button type="button" key={action.label} onClick={() => choose(action)}>
            <Icon name={action.icon} />{action.label}
            {letters && action.keys && <kbd aria-hidden="true">{action.keys.toUpperCase().split('').join(' → ')}</kbd>}
          </button>)}
          {!matches.length && <p role="status">該当する操作はありません。</p>}
        </div>
      </div>
      <label className="sl-letter-keys">
        <input type="checkbox" checked={letters} onChange={toggle} />文字キーを使う
      </label>
      <small>⌘K / Ctrl+K で開く　Esc で閉じる</small>
    </div>
  </Panel>;
}

export function useLinkCommands({ modal, focusDetail, search, create, navigate, manage, importLinks }: Actions) {
  const [open, setOpen] = useState(false);
  const [letters, setLetters] = useState(letterKeysEnabled);
  const prefix = useRef(0);
  const nextFocus = useRef<(() => void) | undefined>(undefined);
  const show = () => setOpen(true);
  // A direct shortcut must focus before the next keystroke. When choosing
  // from the dialog wait for it to release its focus trap first.
  const focus = (target: () => void) => open ? () => { nextFocus.current = target; } : target;
  useEffect(() => {
    if (modal && open) {
      setOpen(false);
      focusDetail();
    }
    if (!open && nextFocus.current) {
      const target = nextFocus.current;
      nextFocus.current = undefined;
      if (!modal) target();
    }
  }, [modal, open, focusDetail]);
  const actions: Command[] = [{ label: 'リンクを検索', icon: 'search', keys: '/', run: focus(search) }];
  if (create) actions.push({ label: 'URLを短縮', icon: 'plus', keys: 'n', run: focus(create) });
  actions.push(
    { label: 'すべてのリンク', icon: 'link', keys: 'gl', run: () => navigate({}) },
    { label: 'お気に入り', icon: 'star', run: () => navigate({ favorite: 'true' }) },
    { label: 'ごみ箱', icon: 'trash', run: () => navigate({ status: 'deleted' }) },
  );
  if (import.meta.env.VITE_WEB_API_ENABLED === 'true') actions.push({ label: 'フォルダ・タグを管理', icon: 'folder', run: manage });
  if (importLinks) actions.push({ label: 'インポート', icon: 'upload', run: importLinks });
  if (analytics) actions.push({ label: 'アクセス分析', icon: 'analytics', keys: 'ga', run: () => location.assign('/analytics') });

  function toggle() {
    setLetters(!letters);
    try { localStorage.setItem(preference, letters ? 'off' : 'on'); }
    catch { /* A blocked preference applies to the current tab only. */ }
  }

  useEffect(() => {
    const clear = () => { prefix.current = 0; };
    function handle(event: KeyboardEvent) {
      const chord = prefix.current > performance.now();
      clear();
      const target = document.activeElement;
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 ||
          event.shiftKey || event.altKey || open || modal ||
          document.querySelector('.MuiModal-root:not(.MuiModal-hidden), dialog[open]') ||
          (target instanceof HTMLElement && (target.isContentEditable ||
            target.matches('input, textarea, select, [role="textbox"], [role="combobox"]')))) return;
      const key = event.key.toLowerCase();
      if (event.metaKey || event.ctrlKey) {
        if (key !== 'k' || event.metaKey === event.ctrlKey) return;
        event.preventDefault();
        show();
      } else if (letters) {
        if (key === 'g') {
          prefix.current = performance.now() + 1000;
          return;
        }
        const action = actions.find(item => item.keys === (chord ? 'g' + key : key));
        if (!action) return;
        event.preventDefault();
        action.run();
      }
    }
    window.addEventListener('keydown', handle);
    window.addEventListener('blur', clear);
    document.addEventListener('focusin', clear);
    return () => {
      window.removeEventListener('keydown', handle);
      window.removeEventListener('blur', clear);
      document.removeEventListener('focusin', clear);
    };
  });

  return {
    open, show,
    dialog: open && !modal && <Commands actions={actions} letters={letters} toggle={toggle} close={() => setOpen(false)} />,
  };
}
