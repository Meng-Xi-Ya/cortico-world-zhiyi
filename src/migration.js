import { DatabaseSync, backup } from 'node:sqlite';
import { existsSync, linkSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

export const noticeKey='upgrade:0.2.0';

// SQLite backup includes committed WAL pages. Never merge, overwrite, or follow a legacy config.
export async function prepareDatabase(root){
  const target=resolve(root,'zhiyi','memory.sqlite'),old=resolve(root,'shiyi-public','memory.sqlite');
  if(existsSync(target)||!existsSync(old))return target;
  const tmp=target+'.'+randomUUID()+'.tmp';
  const source=new DatabaseSync(old,{readOnly:true});
  try{
    await backup(source,tmp);
    const copy=new DatabaseSync(tmp);
    try{
      copy.exec('PRAGMA journal_mode=DELETE');
      if(copy.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('旧库快照校验失败');
      for(const table of ['memories','owner','revisions','owner_suggestions','meta'])copy.prepare(`SELECT * FROM ${table} LIMIT 0`).all();
       copy.exec("DELETE FROM meta WHERE k IN ('endpoint','rerankEndpoint')");
       const counts={};
       for(const t of ['memories','edges','revisions','owner'])counts[t]=copy.prepare(`SELECT count(*) AS n FROM ${t}`).get().n;
       copy.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(noticeKey,JSON.stringify(counts));
    }finally{copy.close()}
    linkSync(tmp,target);
  }catch(cause){throw Error('织忆旧库迁移失败，请保留旧库并检查数据库完整性、磁盘空间和目录权限。',{cause})}
  finally{source.close();if(existsSync(tmp))unlinkSync(tmp)}
  return target;
}
