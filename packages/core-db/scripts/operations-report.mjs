// Local, read-only presentation of existing inventory and usage checks.
// No storage or service discovery, networking, backup execution or restore.
import { backupCoverage } from './check-backup-coverage.mjs';
import { checkD1Usage } from './check-d1-usage.mjs';
import { readLocalJson } from './read-local-json.mjs';

const format = new Intl.NumberFormat('ja-JP');
const counts = n => format.format(n);
const day = 86400000;
const time = value => value ? value.replace('T', ' ').replace(/(?:\.000)?Z$/, ' UTC') : '不明';
const esc = value => String(value).replace(/[&<>"']/g, letter => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[letter]);
const labels = { pair:'両DBの同一世代', key:'別管理の鍵による復号', external:'外部複製' };
const periods = [['daily','日次',7],['weekly','週次（月曜始まり）',4],['monthly','月次',12]];
const usageLabels = [
  ['dailyRowsRead','日次読取行数'],['dailyRowsWritten','日次書込行数'],
  ['accountBytes','アカウント総容量'],['coreBytes','Core DB 容量'],['analyticsBytes','Analytics DB 容量'],
];
const levels = {'below-warning':'警戒未満',warning:'警戒',P2:'P2',P1:'P1',unknown:'不明'};
const causes = {
  'missing-reading':'計測値全体が未入力', 'missing-used':'使用量不明', 'missing-limit':'上限不明',
  'missing-time':'計測時刻不明', future:'未来の計測時刻', stale:'許容経過時間超過',
  'previous-day':'日次枠のUTC日付違い', 'different-times':'総容量と各DBの計測時刻が異なる',
};
const activity = {
  clickNotifications:'クリック通知', metadata:'メタデータ取得', linkHealth:'死活確認',
  detailRollups:'詳細集計', noncriticalWebhooks:'重要度の低い配信',
};
const list = items => items.length ? '<ul>'+items.map(item=>'<li>'+item+'</li>').join('')+'</ul>' : '';
const duration = millis => {
  const minutes = Math.floor(millis/60000);
  return millis > 0 && minutes === 0 ? '1分未満' : Math.floor(minutes/60)+'時間'+minutes%60+'分';
};
function detail(label, value) {
  return '<div><dt>'+label+'</dt><dd>'+esc(value)+'</dd></div>';
}
function unavailable(text) {
  return '<p class="notice">未確認 — '+text+'</p>';
}

function coverageSection(report) {
  if (!report) return unavailable('世代台帳の申告なし。保存状況は判断できません。');
  const review = report.review;
  const latest = review?.latestCapture;
  const historic = review && (review.initialInterval.overdueMs > 0 || review.intervalsOver24h.length > 0);
  const state = report.complete ? '現在の保持条件を充足（申告上）' : '要確認 — 保持条件が未充足または未検証';
  return '<p class="status">'+state+'</p><dl class="metrics">'+
    detail('最新の確認済み取得点',time(report.latestVerifiedAt))+
    detail('次の24時間期限',time(report.nextDueAt))+
    detail('取得間隔',report.latestVerifiedAt ? (report.within24h?'24時間以内':'期限超過') : '確認済み取得点なし')+
    (latest ? detail('最新取得（未確認を含む）',time(latest.capturedAt)) : '')+
    '</dl>'+
    (latest?.unverified.length ? '<p class="notice">最新取得の未確認項目：'+latest.unverified.map(name=>labels[name]).join('、')+'。新しい取得で期限は延びません。</p>' : '')+
    '<h3>保持条件（日・週・月）</h3><p>基準日 '+esc(report.throughUTC)+' UTC。日・週・月は重複して数えられます。</p>'+
    '<div class="cards">'+periods.map(([key,label,target])=>{
      const missing=report.gaps[key];
      return '<div class="card"><h4>'+label+'</h4><p class="value">'+(target-missing.length)+' / '+target+'</p>'+
        (missing.length?'<p>未充足の期間</p><p class="dates">'+missing.map(esc).join('、')+'</p>':'<p>全期間に確認済み世代あり</p>')+'</div>';
    }).join('')+'</div>'+
    '<h3>未確認項目の延べ件数</h3><dl class="metrics">'+Object.entries(labels).map(([name,label])=>detail(label,counts(report.unverified[name])+'件')).join('')+
    '</dl><p class="hint">同じ世代の複数項目が未確認の場合もあります。保持条件の充足は復旧成功の証明ではありません。</p>'+
    (review ? '<h3>全取得記録のある範囲</h3><p>'+esc(time(review.allCapturesSince))+' 以降・確認済み '+counts(review.verifiedCount)+'件</p>'+
      (historic ? '<p class="notice">過去に24時間を超えた区間があります。現在の保持条件とは別に確認してください。</p>' : review.verifiedCount<2 ? '<p>確認済み取得点が2件未満のため、取得点同士の間隔は比較できません。</p>' : '<p>申告範囲の確認済み取得点間に24時間超過はありません。</p>')+
      (review.initialInterval.overdueMs>0 ? '<p>開始から最初の確認済み取得点まで（確認済みがなければ点検時刻まで）：超過 '+duration(review.initialInterval.overdueMs)+'</p>' : '')+
      list(review.intervalsOver24h.map(interval=>esc(time(interval.from))+' 〜 '+esc(time(interval.through))+'：超過 '+duration(interval.overdueMs))) :
      '<p class="hint">全取得履歴の開始点が未申告です。過去の取得間隔は評価していません。</p>');
}

function capacitySection(report, maxAge) {
  if (!report) return unavailable('使用量の申告なし。残量、警戒候補ともに判断できません。');
  return '<p>計測時刻の許容経過時間：'+counts(maxAge)+'秒。日次の枠はUTCで判断します。総容量に各DBの容量を加算しません。</p>'+
    '<div class="cards usage">'+usageLabels.map(([key,label])=>{
      const row = report[key];
      const unit = row.unit === 'rows' ? '行' : 'バイト';
      const remaining = row.remaining === undefined ? '不明' : counts(row.remaining)+' '+unit;
      const percent = row.percent === undefined ? '不明' : counts(row.percent)+'%';
      const notes = [
        row.reason && causes[row.reason],
        row.inconsistent && '総容量と同時点のDB小計に矛盾あり',
        row.previousLevel && '過去の警戒：'+levels[row.previousLevel]+'（現在の判定ではありません）',
        row.lowerBound && '判明したDB小計だけで総上限の少なくとも '+counts(row.lowerBound.percent)+'%（'+levels[row.lowerBound.level]+'）。総残量は不明です。',
        row.subtotalAdvisory && '判明したDB小計は総上限の '+counts(row.subtotalAdvisory.percent)+'% に相当（再計測の優先度 '+levels[row.subtotalAdvisory.level]+'）。総容量・下限の確定ではありません。',
      ].filter(Boolean);
      return '<div class="card"><h3>'+label+'</h3><p class="status">'+levels[row.level]+'</p>'+
        '<p class="value">'+percent+'</p><p>残量：'+remaining+'</p>'+
        (row.overBy!==undefined ? '<p>超過：'+counts(row.overBy)+' '+unit+'</p>' : '')+
        list(notes.map(esc))+
        (row.review?.length ? '<p>稼働中の確認候補：'+row.review.map(name=>activity[name]).join('、')+
          (row.inconsistent || row.reason==='different-times' ? '（再計測で確認）' : '')+'</p>' :
          row.level==='unknown' ? '<p class="hint">計測値が不明なため確認候補を判断できません。</p>' :
          '<p class="hint">確認候補なし（未申告の処理は対象外）</p>')+
        '</div>';
    }).join('')+'</div><p class="hint">警戒未満は入力された観測値の範囲での判定です。警戒や欠測時の次の操作は再計測と必要な確認です。自動縮退・課金・通知は行いません。</p>';
}

export function syntheticExample(now=Date.now()) {
  const at = offset => new Date(now-offset).toISOString();
  const entry = (offset,verified=true) => ({
    capturedAt:at(offset),pairVerified:true,keyVerified:true,externalVerified:verified,
  });
  const reading = (used,limit,offset=0) => ({used,limit,observedAt:at(offset)});
  return {source:'synthetic',backup:{
    allCapturesSince:at(day*3),records:[entry(4*3600000,false),entry(30*3600000),entry(55*3600000)],
  },usage:{maxAgeSeconds:120,dailyRowsRead:reading(55,100),dailyRowsWritten:reading(95,100),
    accountBytes:reading(null,1000),coreBytes:reading(500,600),analyticsBytes:reading(450,600),
    active:['metadata','linkHealth','detailRollups','noncriticalWebhooks']}};
}

export function operationsReport(input, now=Date.now()) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key=>!['source','backup','usage'].includes(key)) ||
      !['synthetic','declared'].includes(input.source) ||
      (input.usage!=null && input.usage.maxAgeSeconds===undefined)) throw Error('Invalid report input');
  const backup=input.backup==null ? null : backupCoverage(input.backup,now);
  const usage=input.usage==null ? null : checkD1Usage(input.usage,now);
  const needsReview=!backup?.complete || !usage || Object.values(usage).some(row=>row.level!=='below-warning') ||
    !!(backup?.review && (backup.review.initialInterval.overdueMs || backup.review.intervalsOver24h.length));
  const html='<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<meta name="color-scheme" content="light dark"><title>Shoug Link 運用点検票</title><style>'+
    'html{font-family:system-ui,sans-serif;line-height:1.6;color-scheme:light dark;}body{margin:0;}main{max-width:76rem;margin:auto;padding:clamp(1rem,3vw,2rem);overflow-wrap:anywhere;}'+
    'h1{font-size:1.7rem;line-height:1.25;margin:0;}h2{font-size:1.35rem;}h3,h4{font-size:1.05rem;margin:0 0 .4rem;}p{margin:.35rem 0 .7rem;}section{padding:1.2rem 0;border-top:1px solid GrayText;}'+
    '.cards,.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr));gap:.75rem;} .card,.metrics>div{border:1px solid GrayText;border-radius:.7rem;padding:.8rem;min-width:0;}'+
    '.value{font-size:1.35rem;font-weight:650;font-variant-numeric:tabular-nums;}.status{font-weight:650;}.notice{border-inline-start:.25rem solid;padding-inline-start:.75rem;font-weight:600;}'+
    'dt{font-size:.9rem;}dd{margin:0;font-weight:600;font-variant-numeric:tabular-nums;}ul{padding-left:1.25rem;}.hint{font-size:.9rem;}.dates{font-variant-numeric:tabular-nums;}'+
    '@media print{.card,.metrics>div{break-inside:avoid;}main{padding:0;}}'+
    '</style></head><body><main><header><h1>Shoug Link 運用点検票</h1>'+
    '<p class="status">'+(input.source==='synthetic'?'合成例 — 実際の稼働状況ではありません':'手入力の申告 — 実際の稼働状況は未検証です')+'</p>'+
    '<p>点検時刻 '+esc(time(new Date(now).toISOString()))+'。この時点の静的な記録であり、更新されません。サービスに接続しない閲覧用です。</p>'+
    '<p class="notice">'+(needsReview?'要確認の項目があります。該当箇所の再計測と申告内容の確認を行ってください。':'今回の申告値では現在の保持条件を充足し、使用量は警戒未満です。')+'</p></header>'+
    '<section aria-labelledby="backup-heading"><h2 id="backup-heading">バックアップ</h2>'+coverageSection(backup)+'</section>'+
    '<section aria-labelledby="usage-heading"><h2 id="usage-heading">D1 使用量</h2>'+capacitySection(usage,input.usage?.maxAgeSeconds)+'</section>'+
    '<p class="hint">この票は保存・復旧・課金・設定変更を実行しません。バックアップ本体や鍵、接続情報は入力しないでください。</p>'+
    '</main></body></html>';
  return {html,needsReview};
}

if (import.meta.main) {
  try {
    const now=Date.now();
    const input=process.argv.length===3 && process.argv[2]==='--example' ? syntheticExample(now) : await readLocalJson();
    const {html,needsReview}=operationsReport(input,now);
    console.log(html);
    if (needsReview) process.exitCode=1;
  } catch {
    console.error('Expected redacted backup and timestamped usage JSON on stdin (up to 1 MiB), or --example');
    process.exitCode=2;
  }
}
