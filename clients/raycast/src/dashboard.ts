import { open, showToast, Toast } from '@raycast/api';
import { failed, notConfigured, origin } from '@shoug-link/quick-links';
import metadata from '../.generated/profile.json';

export default async function Command() {
  if (!metadata) { await showToast({style:Toast.Style.Failure,title:notConfigured}); return; }
  try { await open(origin); }
  catch { await showToast({style:Toast.Style.Failure,title:failed}); }
}
