import type { RefObject } from 'react';
import TextField from '@mui/material/TextField';
import { setPasswordInput } from '@shoug-link/admin-contract/links';

// The input is intentionally uncontrolled. Only the request receives the
// password. React state, drafts and retry maps never hold even a fingerprint.
export function PasswordField({ input, disabled, invalid, clearError }: {
  input: RefObject<HTMLInputElement | null>; disabled: boolean; invalid: boolean; clearError: () => void;
}) {
  return <TextField label="新しいパスワード" inputRef={input} type="password" autoComplete="new-password"
    required fullWidth disabled={disabled} error={invalid} onChange={clearError}
    slotProps={{ inputLabel: { shrink: true }, htmlInput: { spellCheck: false, autoCapitalize: 'none', maxLength: 512 } }}
    helperText={invalid ? '15〜128文字で入力してください。空白のみ、制御文字は使えません。'
      : '15〜128文字。ほかのサービスで使っていないパスワードを指定してください。'} />;
}

export function takePassword(input: HTMLInputElement | null) {
  if (!input || !setPasswordInput.safeParse({ password: input.value }).success) {
    input?.focus();
    return null;
  }
  const password = input.value;
  input.value = '';
  return password;
}
