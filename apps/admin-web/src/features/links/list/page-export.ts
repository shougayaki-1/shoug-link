import type { ListItem, ListLinks, ListQuery } from './model.ts';
import { scanPages, ScanError } from './scan-pages.ts';

export type PageExportFormat = 'csv' | 'json';
export type ExportScope = 'current-page' | 'selection' | 'matching';
const filenames = {
  'current-page':'shoug-link-page', selection:'shoug-link-selection', matching:'shoug-link-matching',
};

// Deliberately project only user-facing settings, not ETags, IDs, cursor,
// audit information or future fields that might contain protected metadata.
export type ExportItem = Pick<ListItem,'title'|'description'|'shortUrl'|'destinationUrl'|'status'|'startsAt'|'expiresAt'> &
  { isFavorite?: boolean | null };
function exportRow(item: ExportItem) {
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

export async function readMatchingLinks(
  list: ListLinks, filters: ListQuery, signal: AbortSignal, progress: (count: number) => void,
) {
  const rows: ExportItem[] = [];
  const encoder = new TextEncoder();
  let bytes = 0;
  await scanPages(list, filters, signal, (page, count) => {
    // Bound how much projected data a mobile browser holds before serializing.
    const projected = page.map(exportRow);
    bytes += encoder.encode(JSON.stringify(projected)).byteLength;
    if (bytes > 16 * 1024 * 1024) throw new ScanError('書き出すデータが16 MiBを超えました。条件を絞ってください。');
    rows.push(...projected);
    progress(count);
  });
  return rows;
}

export function serializePageExport(items: readonly ExportItem[], format: PageExportFormat, scope: ExportScope = 'current-page') {
  const filename = filenames[scope];
  const rows = items.map(exportRow);
  if (format === 'json') return {
    filename: filename+'.json',
    mimeType: 'application/json;charset=utf-8',
    text: JSON.stringify({ schemaVersion: 1, scope, items: rows }, null, 2) + '\n',
  };
  return {
    filename: filename+'.csv',
    mimeType: 'text/csv;charset=utf-8',
    text: '\uFEFF' + [columns.map(cell).join(','), ...rows.map(row =>
      columns.map(key => cell(row[key])).join(','))].join('\r\n') + '\r\n',
  };
}

export function downloadPageExport(items: readonly ExportItem[], format: PageExportFormat, scope: ExportScope) {
  if (!items.length) return;
  const file = serializePageExport(items, format, scope);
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
