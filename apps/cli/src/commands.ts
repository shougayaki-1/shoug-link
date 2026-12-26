import { randomUUID } from 'node:crypto';
import { Command, CommanderError } from 'commander';
import type { createAdminClient, Link, ListLinks, UpdateLink } from '@shoug-link/admin-sdk';
import { CliError, failure } from './errors.js';
import { saveQr } from './qr.js';

type Api = ReturnType<typeof createAdminClient>;
export interface Terminal {
  out: (value: string) => void;
  err: (value: string) => void;
  stdin: () => Promise<string>;
  copy: (shortUrl: string) => Promise<void>;
  withApi: (run: (api: Api) => Promise<void>) => Promise<void>;
  login: () => Promise<void>;
  logout: () => Promise<void>;
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new CliError('usage');
}

function summary(link: Link) {
  const { id, shortUrl, slug, revision, etag, status, createdAt } = link;
  const url = new URL(shortUrl);
  if (shortUrl.length > 326 || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug) ||
      shortUrl !== 'https://' + url.hostname + '/' + slug) throw new CliError('response');
  return { id, shortUrl, slug, revision, etag, status, createdAt };
}

type WriteOptions = { requestId?: string; ifMatch: string };
type Updates = WriteOptions & { title?: string; destination?: string; favorite?: string; confirm?: boolean };

export async function run(argv: string[], io: Terminal) {
  const root = new Command()
    .name('shoug-link')
    .description('短縮リンクの管理（Staging）')
    .option('--json', '結果を JSON で出力')
    .exitOverride()
    // Commander errors may echo an untrusted argument or a private destination.
    .configureOutput({ writeOut: io.out, writeErr: () => {}, outputError: () => {} });
  let retryId: string | undefined;
  let exitCode = 0;
  function result(record: object, text: string) {
    io.out((root.opts().json ? JSON.stringify(record) : text) + '\n');
  }
  function operation(value?: string) {
    const id = value ?? randomUUID();
    check(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id));
    retryId = id;
    return id;
  }
  async function show(link: Link, copy = false, singleLine = false) {
    const item = summary(link);
    retryId = undefined;
    let copied: boolean | undefined;
    if (copy) {
      try { await io.copy(item.shortUrl); copied = true; }
      catch { copied = false; }
    }
    result({ ...item, copied }, singleLine ? item.shortUrl :
      [item.id, item.status, item.shortUrl, item.etag].join('\t'));
    if (copied === false) {
      io.err(new CliError('clipboard').message + '\n');
      exitCode = 3;
    }
  }

  root.command('login').description('システムブラウザーで認証').action(async () => {
    await io.login();
    result({ authenticated: true }, 'ログインしました。');
  });
  root.command('logout').description('失効を要求して OS の資格情報を削除').action(async () => {
    await io.logout();
    result({ authenticated: false }, 'ログアウトしました。');
  });

  const requestOption = (command: Command) =>
    command.option('--request-id <uuid>', '同じ操作を再試行するときに使う UUIDv4');
  requestOption(root.command('create [url]').description('短縮リンクを作成')
    .option('--stdin', 'URL を標準入力から1行読む')
    .option('--slug <slug>', '短縮名')
    .option('--title <title>', 'タイトル')
    .option('--domain-id <id>', '確認済みドメインの ID')
    .option('--copy', '短縮URLをコピー'))
    .action(async (url, options) => {
      check(Boolean(options.stdin) !== (url !== undefined));
      const destinationUrl: string = options.stdin ? await io.stdin() : url;
      check(/^https?:\/\/[^/?#]/i.test(destinationUrl) && !/[\u0000-\u0020\u007f\\]/.test(destinationUrl));
      const { slug, title, domainId } = options;
      const key = operation(options.requestId);
      await io.withApi(async api =>
        show(await api.createLink({ destinationUrl, slug, title, domainId }, key), options.copy, true));
    });

  for (const search of [false, true]) {
    root.command(search ? 'search <query>' : 'list')
      .description(search ? 'タイトル・短縮名・転送先を検索' : '新しい順に1ページ表示')
      .option('--limit <number>', '件数 1〜200')
      .option('--cursor <value>', '前ページの nextCursor')
      .option('--status <value>', 'active / paused / deleted')
      .option('--favorite', 'お気に入りのみ')
      .option('--domain-id <id>', 'ドメインで絞り込む')
      .option('--folder-id <id>', 'フォルダで絞り込む')
      .option('--tag-ids <ids>', '全て含むタグ ID をカンマ区切りで指定')
      .action((...args: unknown[]) => {
        const { limit, ...filters } = (args.at(-1) as Command).opts();
        if (limit !== undefined) check(/^[1-9][0-9]{0,2}$/.test(limit) && Number(limit) <= 200);
        const query: ListLinks = { ...filters, limit: limit ? Number(limit) : undefined };
        if (search) query.q = args[0] as string;
        return io.withApi(async api => {
          const page = await api.listLinks(query);
          const items = page.items.map(link => ({ ...summary(link), title: link.title }));
          if (page.nextCursor !== null && !/^[a-zA-Z0-9._-]{1,140}$/.test(page.nextCursor)) {
            throw new CliError('response');
          }
          const lines = items.map(item => [item.id, item.status, item.shortUrl,
            item.title.replace(/[\p{Cc}\p{Cf}]/gu, ' ')].join('\t'));
          if (page.nextCursor) lines.push('nextCursor\t' + page.nextCursor);
          result({ items, nextCursor: page.nextCursor }, lines.join('\n'));
        });
      });
  }

  root.command('get <id>').description('ID、状態、短縮URL、更新用 ETag を取得')
    .action(id => io.withApi(async api => show(await api.getLink(id))));
  root.command('copy <id>').description('短縮URLをクリップボードにコピー')
    .action(id => io.withApi(async api => show(await api.getLink(id), true, true)));
  root.command('qr <id>').description('取得した短縮URLを端末内で QR 画像に保存')
    .requiredOption('--output <path>', '新規ファイル .svg / .png')
    .action((id, { output }) => io.withApi(async api => {
      const item = summary(await api.getLink(id));
      await saveQr(item.shortUrl, output);
      result({ id: item.id, saved: true }, 'QR画像を保存しました。');
    }));

  const changes = { update: '設定を変更', pause: '停止', resume: '公開を再開',
    delete: 'ゴミ箱に移動', restore: '削除前の状態に復元', duplicate: '新しい公開URLを複製' };
  for (const [action, label] of Object.entries(changes)) {
    const cmd = requestOption(root.command(action + ' <id>').description(label)
      .requiredOption('--if-match <etag>', 'get で取得した強い ETag（引用符を含む）'));
    if (action === 'update') cmd.option('--title <title>').option('--destination <url>').option('--favorite <true|false>');
    const confirmation = ['delete', 'restore', 'resume', 'duplicate'].includes(action);
    if (confirmation) cmd.option('--confirm', label + 'を確認');
    cmd.action(async (id: string, opts: Updates) => {
      check(!confirmation || opts.confirm);
      const body: UpdateLink = {};
      if (action === 'update') {
        if (opts.title !== undefined) body.title = opts.title;
        if (opts.destination !== undefined) body.destinationUrl = opts.destination;
        if (opts.favorite !== undefined) {
          check(['true','false'].includes(opts.favorite));
          body.isFavorite = opts.favorite === 'true';
        }
        check(Object.keys(body).length > 0);
      }
      const write = { ifMatch: opts.ifMatch, idempotencyKey: operation(opts.requestId) };
      await io.withApi(async api => {
        switch (action) {
          case 'delete': return show(await api.deleteLink(id, write));
          case 'restore': return show(await api.restoreLink(id, write));
          case 'duplicate': return show(await api.duplicateLink(id, write));
          case 'pause': body.status = 'paused'; break;
          case 'resume': body.status = 'active'; break;
        }
        return show(await api.updateLink(id, body, write));
      });
    });
  }

  try {
    await root.parseAsync(argv, { from: 'user' });
    return exitCode;
  } catch (error) {
    if (error instanceof CommanderError && error.exitCode === 0) return 0;
    const reason = error instanceof CommanderError ? new CliError('usage') : failure(error);
    io.err(reason.message + '\n');
    if (retryId && ['transport', 'response', 'login', 'unexpected'].includes(reason.reason)) {
      io.err('同じ入力で再試行する場合は --request-id ' + retryId + ' を指定してください。\n');
    }
    return reason.reason === 'usage' ? 2 : 1;
  }
}
