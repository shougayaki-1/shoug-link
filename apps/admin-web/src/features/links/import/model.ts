import { parseDestination } from '../quick-create/model.ts';

export type ImportFormat = 'text' | 'csv' | 'json';
export const batchSize = 20;
export const maxImportRows = 1_000;
export type Row = {
  line: number;
  url: string;
  title?: string;
  fromExport?: true;
  key: string;
  state: 'ready' | 'duplicate' | 'invalid' | 'retry' | 'created' | 'skipped' | 'existing';
  result?: string;
  reason?: string;
  splitCount?: number;
};

type Source = { line: number; value: unknown };
type CsvRecord = { line: number; cells: string[] };
const columns = new Set([
  'destinationUrl', 'shortUrl', 'title', 'description', 'status', 'isFavorite', 'startsAt', 'expiresAt',
]);

function invalid(line: number, reason: string): Row {
  return { line, url: '', key: crypto.randomUUID(), state: 'invalid', reason };
}

// Keep physical line numbers for multiline quoted fields. A broken quote makes
// subsequent record boundaries ambiguous, so reject the whole document.
function csvRecords(text: string): CsvRecord[] | null {
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let field = '';
  let quoted = false;
  let closed = false;
  let line = 1;
  let start = 1;
  for (let i = 0; i <= text.length; i++) {
    const char = text[i];
    const newline = char === '\n' || char === '\r';
    const crlf = char === '\r' && text[i + 1] === '\n';
    if (quoted) {
      if (char === undefined) return null;
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else {
        field += char;
        if (newline) line++;
        if (crlf) {
          field += '\n';
          i++;
        }
      }
    } else if (char === ',' || newline || char === undefined) {
      if (char === ',') {
        cells.push(field);
      } else {
        if (cells.length || closed || field.trim()) records.push({ line: start, cells: [...cells, field] });
        cells = [];
        if (crlf) i++;
        line++;
        start = line;
      }
      field = '';
      closed = false;
    } else if (closed) {
      return null;
    } else if (char === '"') {
      if (field) return null;
      quoted = true;
    } else {
      field += char;
    }
  }
  return records;
}

function csvSources(text: string): Source[] | string {
  const records = csvRecords(text);
  if (!records) return 'CSVの引用符を確認してください。';
  const [header, ...rows] = records;
  if (!header) return [];
  const names = header.cells.map(name => name.trim());
  if (!names.includes('destinationUrl') || names.some(name => !columns.has(name)) ||
      new Set(names).size !== names.length) {
    return 'CSVの見出しに destinationUrl が必要です。列の重複や未対応の列も確認してください。';
  }
  return rows.map(({ line, cells }) => ({
    line,
    value: cells.length === names.length ? Object.fromEntries(names.map((name, i) => [name, cells[i]])) : null,
  }));
}

// JSON.parse keeps only the last value of a duplicate name. Count member
// separators in valid JSON so even escaped duplicates cannot silently replace
// a destination, status or publication period.
function memberCount(text: string) {
  let quoted = false;
  let members = 0;
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === '\\') i++;
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === ':') members++;
  }
  return members;
}

function jsonSources(text: string): Source[] | string {
  let data: unknown;
  try {
    let members = 0;
    data = JSON.parse(text, (_key, value: unknown) => {
      if (value && typeof value === 'object' && !Array.isArray(value)) members += Object.keys(value).length;
      return value;
    });
    if (members !== memberCount(text)) return 'JSONの同じ項目に複数の値があります。重複を取り除いてください。';
  } catch {
    return 'JSONの構文を確認してください。';
  }
  if (data && typeof data === 'object' && 'schemaVersion' in data && data.schemaVersion === 1 &&
      'items' in data && Object.keys(data).every(key => ['schemaVersion', 'scope', 'items'].includes(key))) {
    data = data.items;
  }
  if (!Array.isArray(data)) return 'JSONはURLの配列または対応するエクスポート形式で入力してください。';
  return data.map((value, index) => ({ line: index + 1, value }));
}

function parseRow({ line, value }: Source, seen: Set<string>, includeTitle: boolean): Row {
  let title: string | undefined;
  let fromExport = false;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (Object.keys(value).some(key => !columns.has(key))) return invalid(line, '未対応の項目があります。');
    const row = value as Record<string, unknown>;
    fromExport = 'shortUrl' in row;
    // This flow creates immediately active URLs and cannot carry restrictions.
    if (('status' in row && row.status !== 'active') ||
        [row.startsAt, row.expiresAt].some(v => v !== undefined && v !== null && v !== '')) {
      return invalid(line, '停止・削除・期間設定のあるリンクは公開登録できません。');
    }
    if (includeTitle && row.title !== undefined && row.title !== null) {
      if (typeof row.title !== 'string' || /[\u0000-\u001f\u007f]/.test(row.title) || row.title.trim().length > 512) {
        return invalid(line, '名前は改行を含まない512文字以内のテキストにしてください。');
      }
      title = row.title.trim();
    }
    value = row.destinationUrl;
  }
  const parsed = typeof value === 'string' && parseDestination(value);
  if (!parsed) return invalid(line, '転送先URLまたは入力形式を確認してください。');
  const url = new URL(parsed).href;
  const state = seen.has(url) ? 'duplicate' : 'ready';
  seen.add(url);
  return { line, url, state, key:crypto.randomUUID(), ...(title && { title }),
    ...(fromExport && { fromExport:true as const }) };
}

export function preview(text: string, format: ImportFormat = 'text', includeTitle = false, split = false): Row[] {
  if (text.length > 82_000) return [invalid(1, '入力は82,000文字以内にしてください。')];
  const input = text.replace(/^\uFEFF/, '');
  let sources: Source[] | string;
  if (format === 'csv') sources = csvSources(input);
  else if (format === 'json') sources = jsonSources(input);
  else sources = input.split(/\r\n?|\n/).flatMap((value, index) => value.trim() ? [{ line: index + 1, value }] : []);
  if (typeof sources === 'string') return [invalid(1, sources)];
  if (sources.length > maxImportRows) return [invalid(1, '空行を除き1,000件以内で入力してください。')];
  if (!split && sources.length > batchSize) {
    return [{ ...invalid(1, '一度に登録できるのは20件までです。'), splitCount:sources.length }];
  }
  // A single set for the whole document, even when reviewing it in parts.
  const seen = new Set<string>();
  return sources.map(source => parseRow(source, seen, includeTitle));
}
