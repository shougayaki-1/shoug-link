import { useClassificationChoices } from '../list/useClassificationChoices.ts';
import { displayJapanTime } from '../editModel.ts';
import { restoreCommand, type RestoreCommand } from './restore.ts';
import {ruleText} from '../rules/labels.ts';
import { useEffect, useId, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import {
  compareLinkVersions, historyDetail, historyPage, linkId as validId,
  type LinkVersion, type LinkVersionSummary, type VersionChange,
} from '@shoug-link/admin-contract/links';

const actions = { create: '作成', edit: '編集', delete: '削除', restore: '復元' };
const fields = {
  rules:'転送ルール',usageLimit:'利用上限',folderId:'フォルダ',tagIds:'タグ',
  startsAt:'開始日時',expiresAt:'終了日時',destinationUrl: 'リンク先URL', title: 'タイトル', description: '説明',
  status: '公開状態', domainId: 'ドメインID', slug: '短縮パス', isFavorite: 'お気に入り',
};
const date = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric',
  hour: '2-digit', minute: '2-digit',
});

type Choices = ReturnType<typeof useClassificationChoices>['choices'];
function display(field: VersionChange['field'], value: VersionChange['before'], choices?: Choices) {
  if (field==='rules' && Array.isArray(value)) return value.length
    ? value.map((rule,i)=>typeof rule==='string'?rule:ruleText(rule,i)).join('\n\n'):'ルールなし';
  if (Array.isArray(value)) return value.length
    ? value.map(id=>choices?.tags.find(tag=>tag.id===id)?.name ?? id).join('、') : '未設定';
  if (field==='folderId' && value) return choices?.folders.find(f=>f.id===value)?.name ?? String(value);
  if (value && typeof value === 'object') return value.maxCount + ' 回' + (value.requiresConfirmation ? '（確認あり）' : '（確認なし）');
  if (field === 'usageLimit' && value === null) return '無制限';
  if (typeof value === 'boolean') return value ? '登録済み' : '未登録';
  if (field === 'status') {
    if (value === 'active') return '公開設定';
    if (value === 'paused') return '一時停止';
    if (value === 'deleted') return '削除済み';
  }
  if (value === undefined) return '記録なし';
  if (value === null) return '未設定';
  if (field==='startsAt'||field==='expiresAt') return displayJapanTime(value) + '（日本時間）';
  return value === '' ? '空欄' : value;
}

class SessionExpired extends Error {}

async function read(linkId: string, suffix: string, signal: AbortSignal): Promise<unknown> {
  if (!validId.safeParse(linkId).success) throw Error();
  const response = await fetch('/internal/api/links/' + linkId + '/versions' + suffix, {
    method: 'GET', signal, credentials: 'same-origin', mode: 'same-origin',
    cache: 'no-store', redirect: 'error', headers: { 'X-Shoug-Web': '1', Accept: 'application/json' },
  });
  if (response.status === 401 || response.status === 403) throw new SessionExpired();
  if (response.status !== 200 || response.headers.get('Content-Type')?.split(';')[0]?.trim() !== 'application/json') {
    throw Error();
  }
  return response.json();
}

async function versionAt(linkId: string, version: number, signal: AbortSignal): Promise<LinkVersion> {
  const result = historyDetail.parse(await read(linkId, '/' + version, signal));
  if (result.version !== version) throw Error();
  return { linkId, ...result };
}

function errorText(error: unknown) {
  return error instanceof SessionExpired
    ? '変更履歴を表示できません。ログイン状態と閲覧権限を確認してください。'
    : '変更履歴を読み込めませんでした。';
}

export function ConflictPreview({ linkId, revision }: { linkId: string; revision: number }) {
  const [latest, setLatest] = useState<LinkVersion>();
  const [error, setError] = useState<string>();
  const [attempt, retry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    async function load() {
      const page = historyPage.parse(await read(linkId, '?limit=1', signal));
      const version = page.items[0]?.version;
      if (!version || version <= revision) throw Error();
      const result = await versionAt(linkId, version, signal);
      if (!controller.signal.aborted) setLatest(result);
    }
    load().catch(reason => {
      if (!controller.signal.aborted) setError(errorText(reason));
    });
    return () => controller.abort();
  }, [linkId, revision, attempt]);

  const {choices} = useClassificationChoices(Boolean(latest?.snapshot.folderId || latest?.snapshot.tagIds?.length));
  if (error) return <Box role="alert">{error}
    <Button onClick={() => { setError(undefined); retry(n => n + 1); }}>再試行</Button>
  </Box>;
  if (!latest) return <Typography role="status">保存済みの値を確認中…</Typography>;
  return <Box sx={{ bgcolor: 'action.hover', p: 2, borderRadius: 3 }}>
    <Typography component="h3" variant="subtitle1">保存済みの内容 ・ 第{latest.version}版</Typography>
    <Box component="dl" sx={{ m: 0 }}>
      {(['title', 'destinationUrl', 'description', 'status', 'startsAt', 'expiresAt', 'isFavorite', 'folderId', 'tagIds'] as const)
        .filter(field=>latest.snapshot[field]!==undefined).map(field =>
        <Box key={field} sx={{ mt: 1 }}>
          <Typography component="dt" variant="body2" color="text.secondary">{fields[field]}</Typography>
          <Box component="dd" sx={{ m: 0, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
            <bdi>{display(field, latest.snapshot[field], choices)}</bdi>
          </Box>
        </Box>
      )}
    </Box>
  </Box>;
}

type RestorePreview = { current: number; shortUrl: string; onRestore: (command:RestoreCommand) => void };

function Difference({ linkId, before, after, restore }: { linkId: string; before: number; after: number; restore?:RestorePreview }) {
  const [selected, setSelected] = useState<RestoreCommand>();
  const shortUrl = restore?.shortUrl;
  const [changes, setChanges] = useState<VersionChange[]>();
  const [error, setError] = useState<string>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    Promise.all([versionAt(linkId, before, controller.signal), versionAt(linkId, after, controller.signal)])
      .then(([left, right]) => {
        if (!controller.signal.aborted) {
          setChanges(compareLinkVersions(left, right));
          setSelected(shortUrl ? restoreCommand(left, right, shortUrl) : undefined);
        }
      })
      .catch(reason => {
        if (!controller.signal.aborted) setError(errorText(reason));
      });
    return () => controller.abort();
  }, [linkId, before, after, attempt, shortUrl]);
  const classification=changes?.some(change=>change.field==='folderId'||change.field==='tagIds') ?? false;
  const {choices} = useClassificationChoices(classification);

  if (error) return <Box role="alert">{error}
    <Button sx={{ minHeight: 48 }} onClick={() => { setError(undefined); retry(n => n + 1); }}>再試行</Button>
  </Box>;
  if (!changes) return <Typography role="status">差分を読み込み中…</Typography>;
  return <>
    <Typography role="status" sx={{ fontWeight: 700 }}>
      {changes.length ? '変更された項目 ' + changes.length + ' 件' : '比較対象の設定に違いはありません。'}
    </Typography>
    {import.meta.env.VITE_PASSWORD_PROTECTION_ENABLED === 'true' &&
      <Typography variant="body2">パスワードは履歴に含まれず、復元しても現在の保護状態が引き継がれます。</Typography>}
    {changes.some(change => change.field === 'usageLimit') &&
      <Typography variant="body2">履歴を復元しても、現在の利用上限と使用済み回数は変わりません。</Typography>}
    {restore && after===restore.current && before<after && changes.some(change => change.field !== 'usageLimit') &&
      (selected ? <Button variant="outlined" onClick={()=>restore.onRestore(selected)}>第{before}版に戻す</Button>
        : <Typography variant="body2">削除済みの版や、短縮URL・公開設定を確認できない版には戻せません。</Typography>)}
    {classification && <Typography variant="body2">分類は現在の名称で表示します。名称を取得できない場合はIDを表示します。</Typography>}
    {changes.map(({ field, before: left, after: right }) => (
      <Box key={field} sx={{ borderTop: 1, borderColor: 'divider', pt: 1.5 }}>
        <Typography component="h4" sx={{ fontWeight: 700 }}>{fields[field]}</Typography>
        <Box component="dl" sx={{ m: 0, mt: 1, display: 'grid', gap: 1,
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 14rem), 1fr))' }}>
          {([['比較元', before, left], ['比較先', after, right]] as const).map(([label, version, value]) => (
            <Box key={version} sx={{ p: 1.5, borderRadius: 3, minWidth: 0,
              bgcolor: 'action.hover', borderLeft: 3, borderColor: version === after ? 'primary.main' : 'divider' }}>
              <Typography component="dt" variant="body2" color={version === after ? 'primary.main' : 'text.secondary'} sx={{ fontWeight: 600 }}>{label} ・ 第{version}版</Typography>
              <Box component="dd" sx={{ m: 0, mt: 0.5, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
                <bdi>{display(field, value, choices)}</bdi>
              </Box>
            </Box>
          ))}
        </Box>
      </Box>
    ))}
  </>;
}

function Timeline({ linkId, restore }: { linkId: string; restore?:RestorePreview }) {
  const heading = useId();
  const [items, setItems] = useState<LinkVersionSummary[]>([]);
  const [continuation, setContinuation] = useState<{ cursor: string; upper: number }>();
  const [next, setNext] = useState<string | null>(null);
  const [before, setBefore] = useState<number>();
  const [after, setAfter] = useState<number>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [attempt, retry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ limit: '20' });
    if (continuation) params.set('cursor', continuation.cursor);
    read(linkId, '?' + params, controller.signal).then(raw => {
      if (controller.signal.aborted) return;
      const page = historyPage.parse(raw);
      if (page.items.length > 20 || page.items.some((item, i) => {
        const upper = i ? page.items[i - 1]!.version : continuation?.upper;
        return upper !== undefined && item.version >= upper;
      }) || (page.nextCursor !== null && (!page.items.length || !page.nextCursor ||
          page.nextCursor === continuation?.cursor))) throw Error();
      setItems(previous => [...previous, ...page.items]);
      setAfter(previous => previous ?? page.items[0]?.version);
      setBefore(previous => previous ?? page.items[continuation ? 0 : 1]?.version);
      setNext(page.nextCursor);
      setLoading(false);
    }).catch(reason => {
      if (!controller.signal.aborted) {
        setLoading(false);
        setError(errorText(reason));
      }
    });
    return () => controller.abort();
  }, [linkId, continuation, attempt]);

  const picker = (label: string, selected: number | undefined, select: (value: number) => void) => (
    <Box component="label" sx={{ display: 'grid', gap: 0.5, minWidth: 0, fontSize: '0.875rem' }}>
      {label}
      <Box component="select" value={selected} onChange={event => select(Number(event.target.value))}
        sx={{ minHeight: 48, minWidth: 0, width: '100%', px: 1, border: 1, borderColor: 'text.secondary',
          borderRadius: 3, color: 'text.primary', bgcolor: 'background.paper', font: 'inherit',
          '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 } }}>
        {items.map(item => <option key={item.version} value={item.version}>
          第{item.version}版 ・ {actions[item.changeType]} ・ {date.format(new Date(item.createdAt))}
        </option>)}
      </Box>
    </Box>
  );

  return <Box component="section" aria-labelledby={heading} sx={{ display: 'grid', gap: 1.5, minWidth: 0,
    gridTemplateColumns: 'minmax(0, 1fr)', py: 2 }}>
    <Typography component="h3" id={heading} variant="h6">変更履歴</Typography>
    {error ? <Box role="alert">{error}
      <Button sx={{ minHeight: 48 }} onClick={() => { setLoading(true); setError(undefined); retry(n => n + 1); }}>再試行</Button>
    </Box> : <>
      {loading && <Typography role="status">履歴を読み込み中…</Typography>}
      {!loading && !items.length && <Typography>変更履歴はありません。</Typography>}
      {items.length === 1 && <Typography>第{items[0]!.version}版のみです。次の変更から比較できます。</Typography>}
      {items.length >= 2 && <>
        <Typography variant="body2" color="text.secondary">
          比較する版を選んでください。日時は日本時間です。パスワード、利用回数、アクセス解析は比較対象外です。
        </Typography>
        <Box sx={{ display: 'grid', gap: 1, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 15rem), 1fr))' }}>
          {picker('比較元', before, setBefore)}
          {picker('比較先', after, setAfter)}
        </Box>
      </>}
      {next && <Button disabled={loading} sx={{ justifySelf: 'start', minHeight: 48 }}
        onClick={() => { setLoading(true); setContinuation({ cursor: next, upper: items.at(-1)!.version }); }}>以前の履歴を読み込む</Button>}
      {before && after && (before === after ? <Typography role="status">異なる版を選んでください。</Typography>
        : <Difference key={before + ':' + after} linkId={linkId} before={before} after={after} restore={restore} />)}
    </>}
  </Box>;
}

export function LinkHistory({ linkId, restore }: { linkId: string; restore?:RestorePreview }) {
  return <Timeline key={linkId} linkId={linkId} restore={restore} />;
}
