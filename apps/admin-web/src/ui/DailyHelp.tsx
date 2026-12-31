import type { ReactNode } from 'react';

function Topic({title,children}: {title:string;children:ReactNode}) {
  return <details><summary>{title}</summary>{children}</details>;
}

// A local, read-only guide. It neither navigates nor invokes any action in
// the current form. The complete limits and caveats live in the user guide.
export function DailyHelp({listing,creation,importing,management}: {
  listing:boolean; creation:boolean; importing:boolean; management:boolean;
}) {
  return <div className="sl-daily-help" aria-label="日常の操作">
    {management && <p>上部の「リンク管理」からリンクの一覧に戻れます。</p>}
    {!listing && !creation && !management && <p>この画面では短縮や検索を利用できません。</p>}
    {creation && <Topic title="短縮URLを作る">
      <p>「リンク先URL」に貼り付けて「短縮する」。名前や短縮名を指定する場合は「作成オプション」で入力し、そのまま「発行」を選びます。</p>
      <p>発行されたURLを確認し、「URLをコピー」でコピーできます。</p>
    </Topic>}
    {listing && <Topic title="短縮URLを探す">
      <p>検索欄に短縮URLを貼り、「短縮URLで探す」が表示されたら選びます。ドメインを含めて主URLが一致するものを探します。</p>
      <p>見つからない場合は「続きを探す」や「ごみ箱で探す」を確認してください。別名URLは対象外です。</p>
    </Topic>}
    {creation && <Topic title="作成結果が確認できないとき">
      <p>新しく作り直す前に、{listing ? '一覧で' : ''}登録状況を確認してください。「未確認の入力」があれば元の内容を戻せます。</p>
      <p>再試行は、このタブを開いたまま、最初の送信から23時間未満に「同じ操作を再試行」を選びます。</p>
    </Topic>}
    {(listing || creation) && <Topic title="QRコードを作る">
      <p>作成結果{listing && 'やリンクの操作'}の「QRコード」を開きます。短縮URLを一緒に印刷するなら「QRの下に短縮URLを表示」を選びます。</p>
      <p>「スタイルを保存」は色などをこの端末に保存します。URLやロゴは保存しません。</p>
    </Topic>}
    {listing && creation && <Topic title="リンクを整理する">
      <p>一覧のリンク名を選ぶと詳細を確認して編集できます。よく使うリンクはお気に入りにすると探しやすくなります。</p>
      <p>削除済みのリンクは設定の「ごみ箱」から確認できます。</p>
      <p>フォルダは階層から開き、リンクの移動・タグ付けは詳細または選択後の一括操作で行えます。</p>
    </Topic>}
    {(importing || listing) && <Topic title={importing && listing ? 'まとめて登録・出力' : importing ? 'まとめて登録' : 'まとめて出力'}>
      {importing && <p>一覧上部の「インポート」から内容と重複を確認し、1回20件まで登録できます。</p>}
      {listing && <p>選択中の「エクスポート」で選択分を、設定の「エクスポート」で現在のページや条件に合う全ページを保存できます。転送先の完全なURLと説明も含まれます。</p>}
    </Topic>}
    {listing && <Topic title="キーボードで操作する">
      <dl>
        <dt><kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd></dt><dd>操作メニューを開く</dd>
        <dt><kbd>/</kbd></dt><dd>検索欄に移動</dd>
        {creation && <><dt><kbd>N</kbd></dt><dd>URL 欄に移動</dd></>}
      </dl>
      <p>設定に戻り、「操作メニュー・キー設定」を開くと文字キーをオフにできます。</p>
    </Topic>}
  </div>;
}
