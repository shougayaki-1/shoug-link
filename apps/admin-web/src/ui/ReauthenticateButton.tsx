import Button from '@mui/material/Button';

// Re-enter the current protected document through ordinary top-level Access
// navigation. Do not construct a login URL, copy draft data, store credentials,
// or bypass Access. The current URL's existing filters remain intact.
export function ReauthenticateButton() {
  return <Button color="inherit" onClick={()=>location.reload()}>再ログイン</Button>;
}
