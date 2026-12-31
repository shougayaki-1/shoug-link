import { useState } from 'react';
import { createInput } from '@shoug-link/admin-contract/links';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import TextField from '@mui/material/TextField';
import { Icon } from '../../../ui/Icon.tsx';
import { Panel } from '../../../ui/Panel.tsx';
import { availableClassification, ClassificationEditor, type ClassificationPatch } from '../ClassificationEditor.tsx';
import { useClassificationChoices } from '../list/useClassificationChoices.ts';
import { createErrors, parseDestination, type DomainChoice } from './model.ts';
import { useDomainChoice } from './useDomainChoice.tsx';

export type Options = {
  title: string; slug: string; description: string; oneUse: boolean; protect: boolean;
  folderId?: string; folderName?: string; tagIds?: string[]; domain?: DomainChoice;
  tagNames?: string[]; classificationRevision?: number;
};
export const defaults: Options = { title: '', slug: '', description: '', oneUse: false, protect: false };
export type UnavailableSetting = 'missing' | 'renamedDomain';
const unassigned = { folderId: null, tagIds: [] };

export function sameClassification(choices: ReturnType<typeof useClassificationChoices>['choices'], value: Options) {
  return availableClassification(choices, value)
    && (!value.folderId || choices?.folders.find(item => item.id === value.folderId)?.name === value.folderName)
    && !value.tagIds?.some((id, index) => choices?.tags.find(item => item.id === id)?.name !== value.tagNames?.[index]);
}

export function CreateOptions({ value, destination, canRead, online, apply, issue, close }: {
  value: Options; destination: string; canRead: boolean; online: boolean;
  apply: (next: Options, destination: string) => void;
  issue: (next: Options, destination: string) => void;
  close: (unavailable?: UnavailableSetting) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [url, setUrl] = useState(destination);
  const enabled = import.meta.env.VITE_WEB_API_ENABLED === 'true' && canRead;
  const assigned = !!(draft.folderId || draft.tagIds?.length);
  const [classifying, setClassifying] = useState(assigned);
  const catalog = useClassificationChoices(enabled && (classifying || assigned));
  const classification = {
    item: unassigned, catalog, value: { folderId: draft.folderId, tagIds: draft.tagIds }, disabled: !enabled,
    onChange: ({ folderId, tagIds }: ClassificationPatch) => setDraft({ ...draft, folderId: folderId ?? undefined, tagIds }),
  };
  const slug = draft.slug.trim();
  const invalidSlug = !!slug && !createInput.shape.slug.safeParse(slug).success;
  const domain = useDomainChoice({ enabled, value: draft.domain, slug: invalidSlug ? '' : slug.toLowerCase(),
    change: choice => setDraft({ ...draft, domain: choice }) });
  const invalidDescription = !createInput.shape.description.safeParse(draft.description).success;
  const invalid = invalidSlug || invalidDescription || domain.invalid || !availableClassification(catalog.choices, draft);
  const validUrl = parseDestination(url);
  const needsRead = !canRead && !!(draft.description || draft.folderId || draft.tagIds?.length || draft.domain);
  function normalized(): Options {
    return { ...draft, title: draft.title.trim(), slug: slug.toLowerCase(),
      description: draft.description.trim() ? draft.description : '',
      classificationRevision: assigned ? catalog.revision : undefined,
      tagNames: draft.tagIds?.map(id => catalog.choices?.tags.find(tag => tag.id === id)?.name ?? ''),
      folderName: catalog.choices?.folders.find(folder => folder.id === draft.folderId)?.name };
  }
  function dismiss() {
    // Discard only the draft. A confirmed change to the choices used by the
    // parent form still matters, even if the user pressed Reset in this panel.
    if (domain.domains && value.domain) {
      const current = domain.domains.find(item => item.id === value.domain?.id);
      if (!current) return close('missing');
      if (current.hostname !== value.domain.hostname) return close('renamedDomain');
    }
    if (catalog.choices && !sameClassification(catalog.choices, value)) return close('missing');
    close();
  }
  return <Panel title="作成オプション" close={dismiss}>
    <form className="sl-options" onSubmit={event => {
      event.preventDefault();
      if (invalid || !validUrl || !online || needsRead) return;
      // Password-enabled builds still use the main form's ephemeral password
      // field. The normal production path issues immediately from this panel.
      if (draft.protect) apply(normalized(), validUrl);
      else issue(normalized(), validUrl);
    }} onKeyDown={event => {
      if (event.key === 'Enter' && (event.repeat || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) event.preventDefault();
    }}>
      <div className="sl-form-fields">
        <TextField label="リンク先URL" placeholder="https://…" type="url" value={url} autoComplete="off"
          onChange={e => setUrl(e.target.value)} error={!!url.trim() && !validUrl}
          helperText={!!url.trim() && !validUrl ? 'http:// または https:// で始まるURLを入力してください。' : undefined}
          slotProps={{ htmlInput: { inputMode: 'url', autoCapitalize: 'none', spellCheck: false } }} />
        <TextField label="名前" placeholder="省略可" value={draft.title} autoComplete="off"
          onChange={e => setDraft({ ...draft, title: e.target.value })} slotProps={{ htmlInput: { maxLength: 512 } }} />
        <TextField label="短縮名" placeholder="空欄なら自動で設定" value={draft.slug} autoComplete="off"
          onChange={e => setDraft({ ...draft, slug: e.target.value })} error={invalidSlug}
          helperText={invalidSlug ? '英数字で始まる64文字以内の半角英数字、-、_ を使えます。' : '空欄なら自動で設定します。大文字は小文字になります。'}
          slotProps={{ htmlInput: { autoCapitalize: 'none', spellCheck: false } }} />
        {domain.field}
        {import.meta.env.VITE_WEB_API_ENABLED === 'true' &&
          <TextField label="説明" placeholder="省略可" multiline minRows={2} maxRows={5}
            disabled={!canRead} autoComplete="off" value={draft.description} error={invalidDescription}
            helperText={invalidDescription ? '説明は4096文字以内で入力してください。' : !canRead ? createErrors.read : undefined}
            onChange={e => setDraft({ ...draft, description: e.target.value })} />}
        {enabled && <details className="sl-expand" open={classifying} onToggle={event => setClassifying(event.currentTarget.open)}>
          <summary>フォルダ・タグ<Icon name="down" /></summary>
          <div className="sl-fields">
            <ClassificationEditor {...classification} />
            <ClassificationEditor {...classification} tagsOnly />
            {assigned && <Button type="button" onClick={() => classification.onChange({})}>分類を解除</Button>}
          </div>
        </details>}
        {import.meta.env.VITE_WEB_API_ENABLED === 'true' && import.meta.env.VITE_STRICT_LIMITS_ENABLED === 'true' &&
          <FormControlLabel label="1回限定で作成（転送前に確認画面を表示）"
            control={<Checkbox checked={draft.oneUse} onChange={e => setDraft({ ...draft, oneUse: e.target.checked })} />} />}
        {import.meta.env.VITE_WEB_API_ENABLED === 'true' && import.meta.env.VITE_PASSWORD_PROTECTION_ENABLED === 'true' &&
          <FormControlLabel label="パスワードで保護して作成"
            control={<Checkbox checked={draft.protect} onChange={e => setDraft({ ...draft, protect: e.target.checked })} />} />}
      </div>
      <div className="sl-panel-actions">
        <Button type="button" onClick={() => setDraft(defaults)}>リセット</Button>
        <Button type="button" disabled={invalid} onClick={() => apply(normalized(), url)}>下書きに戻る</Button>
        <Button variant="contained" type="submit" disabled={invalid || !validUrl || !online || needsRead}>{draft.protect ? 'パスワード入力へ' : '発行'}</Button>
      </div>
    </form>
  </Panel>;
}
