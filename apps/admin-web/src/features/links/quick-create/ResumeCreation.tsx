import { useState } from 'react';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import { Panel } from '../../../ui/Panel.tsx';
import type { defaults, UnavailableSetting } from './CreateOptions.tsx';

// Only displayable fields. Never pass the idempotency key or a password to
// the picker. A draft without a timestamp has not been sent.
export type CreationDraft = {
  value: string;
  options: typeof defaults;
  unavailable?: UnavailableSetting;
  submittedAt?: number;
};

const time = new Intl.DateTimeFormat('ja-JP', {
  timeZone:'Asia/Tokyo', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23',
});

function label(draft: CreationDraft) {
  if (draft.submittedAt === undefined) return '書きかけの入力';
  const { title, slug } = draft.options;
  return [time.format(draft.submittedAt), title, slug && '/' + slug, new URL(draft.value).hostname]
    .filter(Boolean).join(' ・ ');
}

export function ResumeCreation({ choices, unsent, clearsPassword, close, restore }: {
  choices: CreationDraft[];
  unsent: boolean;
  clearsPassword: boolean;
  close: () => void;
  restore: (draft: CreationDraft) => void;
}) {
  const [index, select] = useState(0);
  const draft = choices[index];
  if (!draft) return null;
  const { title, slug, description, domain, folderName, tagIds, tagNames, protect, oneUse } = draft.options;
  const replaces = unsent && draft.submittedAt !== undefined && choices.some(d => d.submittedAt === undefined);
  const details = [domain?.hostname, slug && '/' + slug, folderName && 'フォルダ「' + folderName + '」',
    oneUse && '1回限定', protect && 'パスワード保護'].filter(Boolean).join(' ・ ');
  return <Panel title="作成を再開" close={close}>
    <div className="sl-options">
      {choices.length > 1 && <label className="sl-select-field"><span>入力を選択</span>
        <select value={index} onChange={event => select(Number(event.target.value))}>
          {choices.map((item, i) => <option key={i} value={i}>{i + 1}. {label(item)}</option>)}
        </select>
      </label>}
      <div aria-live="polite">
        {draft.submittedAt === undefined ? '書きかけの入力' : '結果未確認 ・ 初回送信 ' + time.format(draft.submittedAt) + '（日本時間）'}
        {title && <div><strong>{title}</strong></div>}
        {details && <div>{details}</div>}
      </div>
      <TextField label="リンク先URL" value={draft.value} multiline maxRows={4} fullWidth autoComplete="off"
        slotProps={{ input: { readOnly:true }, htmlInput: { dir:'ltr', spellCheck:false } }} />
      {!!tagIds?.length && <TextField
        label={(draft.submittedAt === undefined ? '下書きのタグ' : '送信時のタグ') + '（' + tagIds.length + '件）'}
        value={tagIds.map((_, index) => tagNames?.[index] || '名前を確認できません').join('\n')}
        multiline maxRows={3} fullWidth autoComplete="off"
        slotProps={{ input:{ readOnly:true }, htmlInput:{ spellCheck:false } }} />}
      {description && <TextField label="説明" value={description} multiline maxRows={3} fullWidth
        slotProps={{ input: { readOnly:true } }} />}
      <div>
        入力を戻すだけで、送信はしません。
        {(protect || clearsPassword) && 'パスワードは残りません。保護する場合は再入力してください。'}
        {replaces ? '書きかけの1件は残り、今の入力は失われます。' :
          unsent && '今の入力はこの画面で一時的に残します。'}
      </div>
      <div className="sl-panel-actions">
        <Button onClick={close}>キャンセル</Button>
        <Button variant="contained" onClick={() => restore(draft)}>{replaces ? '今の入力を置き換える' : '入力に戻す'}</Button>
      </div>
    </div>
  </Panel>;
}
