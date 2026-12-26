import { showToast, Toast } from '@raycast/api';
import { failed, notConfigured } from '@shoug-link/quick-links';
import { run } from './client';

export default async function Command() {
  if (!run) { await showToast({style:Toast.Style.Failure,title:notConfigured}); return; }
  const response = await run({kind:'logout'});
  if (response.kind === 'status') {
    await showToast({style:Toast.Style.Success,title:'ログアウトしました',message:response.warning});
  } else {
    await showToast({style:Toast.Style.Failure,title:failed});
  }
}
