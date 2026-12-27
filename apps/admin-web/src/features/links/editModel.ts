import type { UpdateLink } from '@shoug-link/admin-contract/links';
import type { ListItem } from './list/model.ts';
import { parseDestination } from './quick-create/model.ts';

export const periodFields = [['startsAt', '開始日時'], ['expiresAt', '終了日時']] as const;
function japanTime(value?: string | null) {
  return value ? new Date(Date.parse(value) + 9 * 3600000).toISOString().slice(0, -1) : '';
}

export function editFields(item: ListItem) {
  // Compare against the browser's displayed line endings. Editing only the
  // status must preserve the original CRLF and an empty, non-null description.
  return {
    title: item.title.replace(/[\r\n]/g, ''),
    description: (item.description ?? '').replace(/\r\n?/g, '\n'),
    destinationUrl: item.destinationUrl,
    status: item.status === 'paused' ? 'paused' as const : 'active' as const,
    startsAt: japanTime(item.startsAt),
    expiresAt: japanTime(item.expiresAt),
  };
}

export function editPatch(item: ListItem, fields: ReturnType<typeof editFields>, classification: Pick<UpdateLink, 'folderId' | 'tagIds'>) {
  const initial = editFields(item);
  const changes: UpdateLink = { ...classification };
  const url = parseDestination(fields.destinationUrl);
  if (!url) return { error: '有効なHTTPまたはHTTPSのURLを入力してください。' };
  if (url !== initial.destinationUrl) changes.destinationUrl = url;
  if (fields.title !== initial.title) changes.title = fields.title.trim();
  if (fields.description !== initial.description) changes.description = fields.description || null;
  if (fields.status !== initial.status) changes.status = fields.status;
  for (const [key] of periodFields) {
    if (fields[key] === initial[key]) continue;
    const instant = fields[key] ? new Date(fields[key] + '+09:00') : null;
    if (instant && !Number.isFinite(instant.getTime())) return { error: '日時を確認してください。' };
    const value = instant?.toISOString() ?? null;
    if (value !== (item[key] ?? null)) changes[key] = value;
  }
  const start = changes.startsAt === undefined ? item.startsAt : changes.startsAt;
  const end = changes.expiresAt === undefined ? item.expiresAt : changes.expiresAt;
  if (start && end && start >= end) return { error: '終了日時は開始日時より後にしてください。' };
  return { changes };
}
