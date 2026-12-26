import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';

export function fixture(t) {
  const sql=new DatabaseSync(':memory:',{enableForeignKeyConstraints:true});
  t.after(()=>sql.close());
  sql.exec(readFileSync(new URL('../migrations/0001_rollups.sql',import.meta.url),'utf8'));
  const trace=[];
  const db={
    prepare(statement) {
      return {bind(...args){return {statement,args};}};
    },
    async batch(statements) {
      trace.push(statements);
      sql.exec('BEGIN');
      try {
        const result=statements.map(({statement,args})=>{
          const q=sql.prepare(statement);
          if (q.columns().length) return {success:true,meta:{changes:0},results:q.all(...args).map(row=>({...row}))};
          return {success:true,meta:{changes:q.run(...args).changes},results:[]};
        });
        sql.exec('COMMIT');
        return result;
      } catch(error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return {sql,db,trace};
}
