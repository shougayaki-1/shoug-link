import { useEffect, useState } from 'react';
import Button from '@mui/material/Button';
import type { PublicDomain } from '@shoug-link/admin-contract/links';
import { Icon } from '../../../ui/Icon.tsx';
import { domains as loadDomains } from '../aliases/requests.ts';
import type { DomainChoice } from './model.ts';

type Props = {
  enabled: boolean;
  value?: DomainChoice;
  slug: string;
  change: (choice?: DomainChoice) => void;
};

export function useDomainChoice({ enabled, value, slug, change }: Props) {
  const [open, setOpen] = useState(!!value);
  const [domains, setDomains] = useState<PublicDomain[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const requested = enabled && (open || !!value);
  useEffect(() => {
    if (!requested || domains) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    setFailed(false);
    loadDomains(signal).then(items => {
      if (new Set(items.map(item => item.hostname)).size !== items.length || items.filter(item => item.isDefault).length > 1) {
        throw new Error('Ambiguous domain list');
      }
      if (!controller.signal.aborted) setDomains(items);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [requested, domains, attempt]);

  // Omitting domainId means "use the default at creation". Choosing a name
  // explicitly pins both its ID and hostname, even if it is today's default.
  const invalid = !!value && !domains?.some(item => item.id === value.id && item.hostname === value.hostname);
  const field = enabled && <details className="sl-expand" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>短縮ドメイン<Icon name="down" /></summary>
    <div className="sl-fields">
      {failed ? <div role="alert">短縮ドメインを取得できませんでした。
        <Button type="button" onClick={() => retry(n => n + 1)}>再取得</Button></div>
        : !domains ? <span role="status">短縮ドメインを読み込み中…</span>
        : !domains.length ? <span role="status">利用できる短縮ドメインがありません。</span>
        : <label className="sl-select-field">
          <span>使用するドメイン</span>
          <select value={invalid ? 'missing' : value?.id ?? ''} onChange={event => {
            const next = domains.find(item => item.id === event.target.value);
            change(next && { id: next.id, hostname: next.hostname });
          }}>
            {invalid && <option disabled value="missing">以前の選択は利用できません</option>}
            <option value="">既定のドメインを使う</option>
            {domains.map(item => <option key={item.id} value={item.id}>
              {item.hostname}{item.isDefault ? '（現在の既定）' : ''}
            </option>)}
          </select>
        </label>}
      {value && invalid && (domains || failed) && <div role="alert">
        <bdi>{value.hostname}</bdi> の利用を確認できません。
        <Button type="button" onClick={() => change()}>既定に戻す</Button>
      </div>}
      {value && !invalid && <bdi dir="ltr">{slug ? 'https://' + value.hostname + '/' + slug : value.hostname}</bdi>}
    </div>
  </details>;
  return { field, invalid, domains };
}
