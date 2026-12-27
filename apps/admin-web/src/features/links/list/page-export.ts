import type { ListItem } from './model.ts';

export type PageExportFormat = 'csv' | 'json';

// Deliberately project only user-facing settings, not ETags, IDs, cursor,
// audit information or future fields that might contain protected metadata.
function exportRow(item: ListItem) {
  return {
    title: item.title,
    description: item.description,
    shortUrl: item.shortUrl,
    destinationUrl: item.destinationUrl,
    status: item.status,
    isFavorite: item.isFavorite ?? null,
    startsAt: item.startsAt ?? null,
    expiresAt: item.expiresAt ?? null,
  };
}

const columns = ['title', 'description', 'shortUrl', 'destinationUrl', 'status',
  'isFavorite', 'startsAt', 'expiresAt'] as const;

// A quoted CSV cell is not sufficient to prevent spreadsheet formulas.
// Neutralize ASCII and full-width formula leaders, including after whitespace,
// format characters or controls. Prefix initial controls as well. JSON
// remains the exact (non-spreadsheet) alternative for round-tripping text.
function cell(value: string | boolean | null) {
  const text = value === null ? '' : String(value);
  const risky = /^[\p{Cc}\p{Cf}]/u.test(text) ||
    /^[\s\p{Cc}\p{Cf}]*[=+\-@＝＋－＠]/u.test(text);
  return '"' + (risky ? "'" : '') + text.replaceAll('"', '""') + '"';
}

export function serializePageExport(items: readonly ListItem[], format: PageExportFormat, selected = false) {
  const filename = selected ? 'shoug-link-selection' : 'shoug-link-page';
  const rows = items.map(exportRow);
  if (format === 'json') return {
    filename: filename+'.json',
    mimeType: 'application/json;charset=utf-8',
    text: JSON.stringify({ schemaVersion: 1, scope: selected ? 'selection' : 'current-page', items: rows }, null, 2) + '\n',
  };
  return {
    filename: filename+'.csv',
    mimeType: 'text/csv;charset=utf-8',
    text: '\uFEFF' + [columns.map(cell).join(','), ...rows.map(row =>
      columns.map(key => cell(row[key])).join(','))].join('\r\n') + '\r\n',
  };
}

export function downloadPageExport(items: readonly ListItem[], format: PageExportFormat, selected = false) {
  if (!items.length) return;
  const file = serializePageExport(items, format, selected);
  const url = URL.createObjectURL(new Blob([file.text], { type: file.mimeType }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file.filename;
  try {
    document.body.append(link);
    link.click();
    // Give the browser time to consume the Blob for the user-initiated
    // download, then release it; no app storage, upload or remote fetch.
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  } finally {
    link.remove();
  }
}
