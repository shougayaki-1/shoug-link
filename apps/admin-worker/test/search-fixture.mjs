import {primary,secondary} from './fixture.mjs';

const uuid=(kind,n)=>`a0b0c0d${kind}-abcd-7000-8000-${String(n).padStart(12,'0')}`;
export const folderId=n=>uuid(1,n);
export const tagId=n=>uuid(2,n);
export const linkId=n=>uuid(3,n);

// Synthetic UUIDs, reserved domains, repeated timestamps and overlapping tags.
// Can also be appended to the signed browser fixture without changing its rows.
export function seedSearch(db) {
  db.exec(`CREATE TEMP TABLE sample AS WITH RECURSIVE seq(n) AS
      (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<10000)
    SELECT n,printf('a0b0c0d3-abcd-7000-8000-%012d',n) AS id,
      1700000000000+60000*(n/4) AS created, n%101=0 AS deleted FROM seq;
    INSERT INTO folders(id,parent_id,name,normalized_name,created_at,updated_at)
    SELECT printf('a0b0c0d1-abcd-7000-8000-%012d',n),
      CASE WHEN n>8 THEN printf('a0b0c0d1-abcd-7000-8000-%012d',1+n%8) END,
      '分野'||n,'分野'||n,created,created FROM sample WHERE n<=40 ORDER BY n;
    INSERT INTO tags(id,name,normalized_name,color,created_at)
    SELECT printf('a0b0c0d2-abcd-7000-8000-%012d',n),
      printf('特集%03d',n),printf('特集%03d',n),NULL,created FROM sample WHERE n<=240;
    INSERT INTO links(id,destination_url,title,description,status,redirect_status,is_favorite,
      query_policy,revision,created_at,updated_at,folder_id,deleted_at,deleted_from_status)
    SELECT id,printf('https://resources%d.example.test/article/%d?source=library&lang=ja',n%21,n),
      CASE WHEN n%4=0 THEN '開発資料 ' ELSE 'Reference ' END||n,
      CASE WHEN n%3<>0 THEN '読書メモ '||n||' 関連記事を確認' END,
      CASE WHEN deleted THEN 'deleted' WHEN n%7=0 THEN 'paused' ELSE 'active' END,
      302,n%13=0,'discard',1,created,created+3600000*(n%23),
      CASE WHEN n%41<>0 THEN printf('a0b0c0d1-abcd-7000-8000-%012d',1+n%40) END,
      CASE WHEN deleted THEN created END,CASE WHEN deleted THEN 'active' END FROM sample;
    INSERT INTO public_urls SELECT id,id,CASE WHEN n%5=0 THEN '${secondary}' ELSE '${primary}' END,
      'ref-'||n,1,1-deleted,created,CASE WHEN deleted THEN created END FROM sample;
    INSERT INTO link_tags
      SELECT id,printf('a0b0c0d2-abcd-7000-8000-%012d',1+n%80),created FROM sample UNION ALL
      SELECT id,printf('a0b0c0d2-abcd-7000-8000-%012d',81+(n/80)%80),created FROM sample UNION ALL
      SELECT id,printf('a0b0c0d2-abcd-7000-8000-%012d',161+(n/7)%80),created FROM sample;
    DROP TABLE sample;`);
}
