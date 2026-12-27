import { useState } from 'react';
import { createInput } from '@shoug-link/admin-contract/links';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import TextField from '@mui/material/TextField';
import { Panel } from '../../../ui/Panel.tsx';

export const defaults = { title: '', slug: '', oneUse: false, protect: false };

export function CreateOptions({ value, apply, close }: {
  value: typeof defaults; apply: (next: typeof defaults) => void; close: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const slug = draft.slug.trim();
  const invalid = !!slug && !createInput.shape.slug.safeParse(slug).success;
  return <Panel title="作成オプション" close={close}>
    <form className="sl-options" onSubmit={event => {
      event.preventDefault();
      if (!invalid) apply({ ...draft, title: draft.title.trim(), slug: slug.toLowerCase() });
    }}>
      <div className="sl-form-fields">
        <TextField label="名前" placeholder="省略可" value={draft.title} autoComplete="off"
          onChange={e => setDraft({ ...draft, title: e.target.value })} slotProps={{ htmlInput: { maxLength: 512 } }} />
        <TextField label="短縮名" placeholder="空欄なら自動で設定" value={draft.slug} autoComplete="off"
          onChange={e => setDraft({ ...draft, slug: e.target.value })} error={invalid}
          helperText={invalid ? '英数字で始まる64文字以内の半角英数字、-、_ を使えます。' : '空欄なら自動で設定します。大文字は小文字になります。'}
          slotProps={{ htmlInput: { autoCapitalize: 'none', spellCheck: false } }} />
        {import.meta.env.VITE_WEB_API_ENABLED === 'true' && import.meta.env.VITE_STRICT_LIMITS_ENABLED === 'true' &&
          <FormControlLabel label="1回限定で作成（転送前に確認画面を表示）"
            control={<Checkbox checked={draft.oneUse} onChange={e => setDraft({ ...draft, oneUse: e.target.checked })} />} />}
        {import.meta.env.VITE_WEB_API_ENABLED === 'true' && import.meta.env.VITE_PASSWORD_PROTECTION_ENABLED === 'true' &&
          <FormControlLabel label="パスワードで保護して作成"
            control={<Checkbox checked={draft.protect} onChange={e => setDraft({ ...draft, protect: e.target.checked })} />} />}
      </div>
      <div className="sl-panel-actions">
        <Button onClick={() => setDraft(defaults)}>リセット</Button>
        <Button variant="contained" type="submit" disabled={invalid}>適用</Button>
      </div>
    </form>
  </Panel>;
}
