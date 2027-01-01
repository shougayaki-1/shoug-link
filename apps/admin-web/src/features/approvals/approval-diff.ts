import type {ApprovalDetails} from '@shoug-link/admin-contract/mcp-approval';

type Settings=NonNullable<ApprovalDetails['before']>;
const publication={active:'公開',paused:'停止',deleted:'ごみ箱'};
export const showDate=(v:string|null)=>v?new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3,hourCycle:'h23'}).format(new Date(v)):'指定なし';
const title=(v:string)=>v===''?'（空欄）':'「'+v+'」';
const folderIds=(s:Settings)=>s.folder?.id??null;
const tagIds=(s:Settings)=>s.tags.map(t=>t.id).sort();
const folderName=(s:Settings)=>s.folder?.name??'なし';
const tagNames=(s:Settings)=>[...s.tags].sort((a,b)=>a.id.localeCompare(b.id)).map(t=>t.name).join('、')||'なし';

// Compare the exact stored/proposed values, never their lossy display strings.
// Show identifiers only where otherwise indistinguishable classification names
// would conceal a real change (for example the same folder name under two parents).
export function approvalDiff(before:Settings,after:Settings):Array<[string,string,string]> {
  const rows:Array<[string,unknown,unknown,string,string]>=[];
  const folderAmbiguous=folderIds(before)!==folderIds(after)&&folderName(before)===folderName(after);
  const tagsAmbiguous=JSON.stringify(tagIds(before))!==JSON.stringify(tagIds(after))&&tagNames(before)===tagNames(after);
  const folder=(s:Settings)=>folderName(s)+(folderAmbiguous&&s.folder?'（ID: '+s.folder.id+'）':'');
  const tags=(s:Settings)=>tagsAmbiguous?s.tags.map(t=>t.name+'（ID: '+t.id+'）').join('、')||'なし':tagNames(s);
  rows.push(['名前',before.title,after.title,title(before.title),title(after.title)],
    ['転送先',before.destinationUrl,after.destinationUrl,before.destinationUrl,after.destinationUrl],
    ['公開設定',before.status,after.status,publication[before.status],publication[after.status]],
    ['フォルダ',folderIds(before),folderIds(after),folder(before),folder(after)],
    ['タグ',tagIds(before),tagIds(after),tags(before),tags(after)],
    ['開始',before.startsAt,after.startsAt,showDate(before.startsAt),showDate(after.startsAt)],
    ['終了',before.expiresAt,after.expiresAt,showDate(before.expiresAt),showDate(after.expiresAt)],
    ['お気に入り',before.isFavorite,after.isFavorite,before.isFavorite?'あり':'なし',after.isFavorite?'あり':'なし']);
  return rows.filter(([,a,b])=>JSON.stringify(a)!==JSON.stringify(b)).map(([label,,,a,b])=>[label,a,b]);
}
