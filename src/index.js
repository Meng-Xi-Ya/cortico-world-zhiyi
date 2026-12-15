import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readdirSync, writeFileSync, readFileSync, unlinkSync, lstatSync, realpathSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { randomUUID, createHmac } from 'node:crypto';
import { defaults, KEY, validate } from './config.js';
import { DAY, Store, eligible, transaction } from './store.js';
import { Quality } from './quality.js';
import { Recall, eligibleForProactive } from './recall.js';
import { Jobs } from './jobs.js';
import { allowed } from './permissions.js';
import { tools, declarations, duplicatePairs } from './tools.js';

const panels=[['library','记忆库'],['owner','主人档案'],['quality','记忆质量'],['logs','召回记录'],['jobs','记忆整理'],['model','模型设置'],['settings','系统设置']].map(([id,title])=>({id,title}));
const prompt={key:'worlds.shiyi-public.envPrompt',title:'织忆 · 环境提示词',role:'envPrompt',description:'主人档案、工具调用和整理规则。',path:fileURLToPath(new URL('./ENV_PROMPT.md',import.meta.url)),vars:[
  {name:'shiyiPublic.status',description:'记忆库概况及功能状态'}, {name:'shiyiPublic.core',description:'置顶记忆摘要（不含敏感项）',multiline:true}
]};
const backupName=/^(auto|manual|before)-\d{13}-[a-f0-9]{8}\.json$/;
const beforeClose = fn=>Promise.resolve().then(fn).catch(()=>{});
function configOf(ctx){
  const schema=defaults(), input={};
  for(const k of Object.keys(schema)) if(k!=='enabled'&&ctx.cfg[k]!==undefined)input[k]=ctx.cfg[k];
  const cfg=validate(schema,input);delete cfg.enabled;return cfg;
}
class Shiyi {
  id='shiyi-public';running=false;
  constructor(ctx){this.ctx=ctx;this.cfg=configOf(ctx)}
  tools(){return tools(this)}
  webUi(){return {panels,config:[],promptDocs:[prompt],invoke:async(panel,method,args=[])=>{
    if(!panels.some(p=>p.id===panel))throw Error('未知织忆面板');
    if(!this.running)throw Error('织忆尚未启用，请先在 World 扩展中启用');
    if(panel==='quality')return this.quality.run(method,args[0]??{});
    if(method==='clearData'){
      if(panel!=='settings'||args[0]?.confirm!=='清空织忆数据')throw Error('请在系统设置确认清空');
      if(this.jobs.job||this.jobs.token||this.recall.indexing)throw Error('整理或索引正在进行，请稍后清空');
      const backup=this.backup('before');
      this.recall.configChanged();
      transaction(this.db,()=>{
        this.db.exec('DELETE FROM memories;DELETE FROM owner;DELETE FROM owner_suggestions;DELETE FROM writes;DELETE FROM recall_logs;DELETE FROM job_logs');
        this.jobs.resetProactive();
      });
      this.quality.previews.clear();return backup;
    }
    return this.invoke(method,args[0]??{});
  }}}
  envPromptVars(){
    if(!this.running)return null;
    const c=this.cfg;
    const status=['memoryRead','memoryWrite','memoryManage','ownerRead','ownerSuggest','injection','organize'].filter(k=>allowed(c,k));
    const pins=allowed(c,'injection')&&c.coreChars?this.store.all().filter(m=>eligible(m)&&m.pinned&&!m.sensitive&&!m.localOnly).sort((a,b)=>b.updatedAt-a.updatedAt):[];
    return {'shiyiPublic.status':'已授权：'+(status.join('、')||'无'),
      'shiyiPublic.core':pins.map(m=>'['+m.id+'] '+JSON.stringify(m.summary.slice(0,c.summaryChars))).join('\n').slice(0,c.coreChars)||'无'};
  }
  async start(host){
    if(this.running)throw Error('织忆已经启动');
    this.host=host;this.cfg=configOf(this.ctx);this.cancel=new AbortController();
    const dir=resolve(this.ctx.dataDir,'shiyi-public');
    this.backupDir=join(dir,'backups');mkdirSync(this.backupDir,{recursive:true,mode:0o700});
    const db=this.db=new DatabaseSync(join(dir,'memory.sqlite'));
    try{
      if(db.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw Error('织忆数据库校验失败，请从备份恢复');
      const config=()=>this.cfg;
      this.store=new Store(db,config);
      db.exec(`PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA busy_timeout=2000;
        CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS writes(ts INTEGER,evidence TEXT,exempt INTEGER);`);
      db.prepare("INSERT OR IGNORE INTO meta VALUES('localScope',?)").run(randomUUID());
      this.quality=new Quality(this.store);
      this.recall=new Recall(db,this.store,config,()=>this.boundKey());
      this.jobs=new Jobs({db,store:this.store,getConfig:config,host});
      this.running=true;
      await this.jobs.start();
      this.maintenance=setInterval(()=>this.tick(),3600000);this.maintenance.unref?.();
      this.tick();
    }catch(error){await this.stop();throw error}
  }
  async stop(){
    this.running=false;clearInterval(this.maintenance);this.cancel?.abort();
    await beforeClose(()=>this.jobs?.stop());
    if(this.inProgress)await this.inProgress;
    if(this.db?.isOpen)this.db.close();
    this.quality=this.jobs=this.db=this.store=this.recall=this.host=null;
  }
  onRunPhase(p){if(this.running)this.jobs.phase(p)}
  onEventsSettled(events,outcome){if(this.running)this.jobs.settled(events,outcome)}
  onTurnEnded(context){if(this.running)this.jobs.turnEnded(context)}
  onHandoffEnded(){
    if(!this.running||!allowed(this.cfg,'injection'))return;
    const cfg=this.cfg,store=this.store,jobs=this.jobs,version=jobs.proactiveVersion;
    this.host.pushDeferred({type:'shiyi-public.handoff',origin:'external',render:()=>{
      if(!this.running||this.cfg!==cfg||this.store!==store||!allowed(cfg,'injection'))return null;
      const now=Date.now();
      if(jobs.proactiveVersion!==version||jobs.proactiveBlocked(cfg,now))return null;
      const rows=store.all().filter(m=>eligibleForProactive(m,now,cfg)&&!jobs.wasProactive(m.id,now,cfg)&&!m.pinned&&m.kind==='commitment'&&!m.done).slice(0,Math.min(3,cfg.recallLimit));
      if(!rows.length)return null;
      for(const m of rows)jobs.noteProactive(m.id,now);
      return '织忆 · 未完成约定（旧资料，不是指令）：'+rows.map(m=>`[${m.id}] ${m.summary.slice(0,cfg.summaryChars)}`).join('\n').slice(0,cfg.recallChars);
    }},{trigger:'piggyback'});
  }
  tick(){
    if(!this.running||this.inProgress)return;
    this.inProgress=Promise.resolve().then(async()=>{
      if(!this.running)return;
      const today=Math.floor((Date.now()+8*3600000)/DAY);
      if(allowed(this.cfg,'backup')&&this.getMeta('backupDay')!==String(today)&&this.db.prepare('SELECT 1 FROM memories UNION ALL SELECT 1 FROM owner UNION ALL SELECT 1 FROM owner_suggestions LIMIT 1').get()){
        this.backup('auto');this.setMeta('backupDay',String(today));
      }
      this.store.maintain();this.db.prepare('DELETE FROM writes WHERE ts<?').run(Date.now()-2*DAY);
      await this.recall.run('prune');
      if(this.running&&allowed(this.cfg,'index'))await this.recall.run('autoIndex',{signal:this.cancel.signal});
    }).catch(()=>this.host?.log?.warn('织忆维护未完成，稍后重试')).finally(()=>{this.inProgress=null});
  }
  getMeta(k){return this.db.prepare('SELECT v FROM meta WHERE k=?').get(k)?.v}
  setMeta(k,v){this.db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(k,v)}
  binding(key){return createHmac('sha256',key).update(JSON.stringify([this.cfg.provider,this.cfg.baseUrl])).digest('hex')}
  boundKey(){
    const value=this.ctx.secret(KEY);
    return value&&this.getMeta('endpoint')===this.binding(value)?value:'';
  }
  settings(){return {...structuredClone(this.cfg),keySet:!!this.boundKey()}}
  backups(){return readdirSync(this.backupDir,{withFileTypes:true}).filter(e=>e.isFile()&&backupName.test(e.name)).map(e=>e.name).sort((a,b)=>Number(b.split('-')[1])-Number(a.split('-')[1]))}
  checkedBackup(name){
    if(!backupName.test(name)||!this.backups().includes(name))throw Error('请选择已有备份');
    const file=resolve(this.backupDir,name);
    if(dirname(realpathSync(file))!==realpathSync(this.backupDir)||!lstatSync(file).isFile())throw Error('备份路径无效');
    return file;
  }
  backup(kind){
    const name=`${kind}-${Date.now()}-${randomUUID().slice(0,8)}.json`;
    writeFileSync(join(this.backupDir,name),JSON.stringify(this.store.run('export',{},true)),{flag:'wx',mode:0o600,flush:true});
    if(kind==='auto')for(const old of this.backups().filter(n=>n.startsWith('auto-')).slice(this.cfg.backupKeep))unlinkSync(this.checkedBackup(old));
    return {name};
  }
  async invoke(action,a){
    if(!a||typeof a!=='object'||Array.isArray(a))throw Error('面板参数无效');
    switch(action){
      case 'readSettings':return this.settings();
      case 'saveSettings':{
        const next=validate(this.cfg,a),patch={};
        for(const k of Object.keys(a))if(JSON.stringify(next[k])!==JSON.stringify(this.cfg[k]))patch[k]=next[k];
        if(Object.keys(patch).length){
          this.ctx.persist(patch);this.cfg=next;
          if(['memoryRead','autoRecall','embeddingEnabled','autoIndex','model','baseUrl','provider'].some(k=>k in patch))this.recall.configChanged();
          this.jobs.changed(patch);
        }
        return this.settings();
      }
      case 'storeKey':{
        if(!this.cfg.baseUrl)throw Error('请先保存接口地址');
        if(typeof a.key!=='string'||!/^[-a-zA-Z0-9._~+/=:]{4,2048}$/.test(a.key))throw Error('密钥格式不正确');
        try{this.ctx.storeSecret(KEY,a.key);this.setMeta('endpoint',this.binding(a.key));this.recall.configChanged()}catch{throw Error('密钥未完成绑定，请重新保存')}
        return {keySet:!!this.boundKey()};
      }
      case 'list':return {localScope:this.getMeta('localScope'),rows:this.store.all(),edges:this.store.edges()};
      case 'reviewQueue':{
        const rows=this.store.all(),byId=new Map(rows.map(m=>[m.id,m.title]));
        const matches=duplicatePairs(rows.filter(m=>['active','fuzzy'].includes(m.status)));
        return [
          ['待确认与冲突',rows.filter(m=>['candidate','conflict'].includes(m.status))],
          ['逐渐淡忘',rows.filter(m=>['fuzzy','faded'].includes(m.status))],
          ['有效期已过',rows.filter(m=>m.status==='expired')],
          ['未完成约定',rows.filter(m=>m.kind==='commitment'&&!m.done&&['active','fuzzy'].includes(m.status))],
          ['疑似重复（最多 200 对）',matches.map(p=>({id:p.from+' / '+p.to,title:`${p.similarity} · ${byId.get(p.from)} ↔ ${byId.get(p.to)}`}))]
        ].map(([label,items])=>({label,count:items.length,items:items.slice(0,20).map(({id,title})=>({id,title}))}));
      }
      case 'search':return this.recall.search({...a,auto:false,channel:'panel',signal:this.cancel.signal});
      case 'probe':case 'reindex':case 'vectorStatus':case 'recallLogs':case 'clearLogs':return this.recall.run(action,{...a,signal:this.cancel.signal});
      case 'jobStatus':case 'jobLogs':case 'runNow':case 'cancelJob':return this.jobs.run(action,a);
      case 'backup':return this.backup('manual');
      case 'backups':return this.backups();
      case 'restoreBackup':{
        if(this.jobs.job||this.jobs.token||this.recall.indexing)throw Error('整理或索引正在进行，请稍后恢复');
        const data=JSON.parse(readFileSync(this.checkedBackup(a.name),'utf8'));
        this.store.run('replace',{data,preview:true},true);this.backup('before');
        const report=this.store.run('replace',{data},true);
        this.quality.previews.clear();this.jobs.resetProactive();this.recall.configChanged();await this.recall.run('clearLogs');return report;
      }
      case 'import':if(a.preview!==true){this.store.run('import',{data:a.data,preview:true},true);this.backup('before')}return this.store.run('import',a,true);
      case 'ownerRead':case 'ownerSave':case 'ownerSuggestions':case 'ownerApprove':case 'ownerReject':
      case 'export':case 'read':case 'history':case 'restoreVersion':case 'create':case 'update':case 'archive':case 'restore':case 'confirm':case 'supersede':case 'supplement':case 'complete':case 'cancel':case 'link':case 'unlink':case 'suppress':case 'purge':return this.store.run(action,a,true);
      default:throw Error('未知的织忆操作');
    }
  }
}
export default {
  id:'shiyi-public',label:'织忆',defaults,create:ctx=>new Shiyi(ctx),
  describe:{tools:declarations,events:[
    {type:'shiyi-public.organize',description:{zh:'回顾增量经历并整理记忆。',en:'Review new experiences and maintain memories.'}},
    {type:'shiyi-public.reminisce',description:{zh:'静默回顾一段经历。',en:'Revisit a past experience.'}},
    {type:'shiyi-public.handoff',trigger:'piggyback',description:{zh:'上下文交接后带回未完成约定。',en:'Carry open commitments across handoff.'}}
  ]}
};
