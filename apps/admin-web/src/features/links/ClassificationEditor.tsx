import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import Button from '@mui/material/Button';
import type { UpdateLink } from '@shoug-link/admin-contract/links';
import type { useClassificationChoices, TagStatus } from './list/useClassificationChoices.ts';
import type { ListItem } from './list/model.ts';

export type ClassificationPatch = Pick<UpdateLink, 'folderId' | 'tagIds'>;

type Props = {
  item: Pick<ListItem, 'folderId' | 'tagIds'>;
  catalog: ReturnType<typeof useClassificationChoices> & { tagStatus?: TagStatus };
  value: ClassificationPatch;
  onChange: (patch: ClassificationPatch) => void;
  disabled: boolean;
  tagsOnly?: boolean;
};

export function availableClassification(choices: Props['catalog']['choices'], { folderId, tagIds }: ClassificationPatch) {
  return (!folderId || !!choices?.folders.some(option => option.id === folderId)) &&
    (!tagIds || tagIds.every(id => choices?.tags.some(option => option.id === id)));
}

// Recheck both the initial assignment and the edits. Even a tag removed in
// the draft must still resolve before we replace the entire set.
export function knownAssignment({ item, catalog, value }: Pick<Props, 'item'|'catalog'|'value'>) {
  const { choices, tagStatus = 'ready' } = catalog;
  return item.folderId !== undefined && !!item.tagIds && !!choices && [item, value].every(({ folderId, tagIds }) =>
    availableClassification(choices, { folderId, tagIds: tagStatus === 'ready' ? tagIds : undefined }));
}

export function ClassificationEditor({ item, catalog, value, onChange, disabled, tagsOnly }: Props) {
  // An older deployment can omit the tag set. Never replace an unknown set.
  if (item.folderId === undefined || !item.tagIds) {
    return tagsOnly ? null : <p>分類情報がないため、フォルダとタグは編集できません。</p>;
  }
  const { choices, failed, retry, tagStatus = 'ready' } = catalog;
  if (!choices) return tagsOnly ? null : failed
    ? <div role="alert">分類を取得できませんでした。<Button onClick={retry}>再試行</Button></div>
    : <div role="status">分類を読み込み中…</div>;
  const folderId = value.folderId === undefined ? item.folderId : value.folderId;
  const tags = value.tagIds ?? item.tagIds;
  if (!knownAssignment({ item, catalog, value })) {
    return tagsOnly ? null : <div role="alert">現在の分類を確認できません。一覧を更新してください。</div>;
  }

  function selectFolder(id: string | null) {
    const next = { ...value };
    if (id === item.folderId) delete next.folderId;
    else next.folderId = id;
    onChange(next);
  }

  function toggleTag(id: string) {
    const next = { ...value };
    const updated = tags.includes(id) ? tags.filter(tag => tag !== id) : [...tags, id].sort();
    const original = item.tagIds ?? [];
    if (original.length === updated.length && original.every(tag => updated.includes(tag))) delete next.tagIds;
    else next.tagIds = updated;
    onChange(next);
  }

  if (!tagsOnly) return <>
    <label className="sl-select-field">
      <span>フォルダ</span>
      <select disabled={disabled} value={folderId ?? ''} onChange={event => selectFolder(event.target.value || null)}>
        <option value="">フォルダなし</option>
        {choices.folders.map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
      </select>
    </label>
    {tagStatus === 'failed' && <div role="alert">分類を取得できませんでした。タグを再読み込みしてください。<Button onClick={retry}>再試行</Button></div>}
    {tagStatus === 'loading' && <div role="status">タグを読み込み中…</div>}
  </>;
  if (tagStatus !== 'ready') return null;
  if (!choices.tags.length) return <p>「フォルダ・タグ」からタグを作成できます。</p>;
  return <fieldset className="sl-tags">
    <legend>タグ（最大50件）</legend>
    {choices.tags.map(tag => {
      const checked = tags.includes(tag.id);
      return <FormControlLabel key={tag.id} label={tag.name} sx={{ m: 0, minHeight: 44, overflowWrap: 'anywhere' }}
        control={<Checkbox checked={checked} disabled={disabled || (!checked && tags.length >= 50)}
          onChange={() => toggleTag(tag.id)} />} />;
    })}
  </fieldset>;
}
