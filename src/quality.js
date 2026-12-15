import {createHash, randomUUID} from 'node:crypto';
import {active, transaction} from './store.js';

const FINDINGS = 50, NEAR_ROWS = 500, GRAM_POSTINGS = 24, HISTORY_PAGE = 25, PREVIEW_MS = 10 * 60_000;
const normalize = text => text.normalize('NFKC').toLowerCase();
const compact = text => normalize(text).replace(/[\s\p{P}]/gu, '');
const indexed = m => !['superseded','archived'].includes(m.status);
const pairKey = (a,b) => a < b ? `${a}/${b}` : `${b}/${a}`;
const relationsKey = e => `${e.from}/${e.to}/${e.type}`;
const sha = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const fingerprint = ({lastRecall,recallCount,...row}) => sha(row);
const undoFingerprint = ({lastRecall,recallCount,locked,updatedAt,...row}) => sha(row);
const memId = /^M[0-9a-f]{16}$/;
const tokenId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const tierRank = {normal:0,important:1,precious:2};
const labels = {pinned:'置顶',sensitive:'敏感',localOnly:'仅本地',suppressed:'禁止自动召回'};
const brief = ({id,title,subject,kind,tier,status,source,provider,occurredAt,confidence,locked,pinned,sensitive,localOnly,suppressed,done}) =>
  ({id,title,subject,kind,tier,status,source,provider,occurredAt,confidence,locked,pinned,sensitive,localOnly,suppressed,done});

function numberFacts(text){
  return normalize(text).match(/[+\-−]?\d+(?:[.,:/-]\d+)*(?:%|°[cf])?/gu)?.map(t=>t.replace('−','-')) ?? [];
}
function stanceFacts(text){
  const facts=new Map(), clause=/^(.{0,24}?)(?:(不喜欢|不喝|不可|不能|不会|没有|不想|不接受|不吃|不去|禁止)|(喜欢|喝|可以|能|会|有|想|接受|吃|去|允许))(.{2,100})$/u;
  for(const s of normalize(text.slice(0,1600)).split(/[。！？!?；;\n]/u).slice(0,16)){
    const m=clause.exec(s.trim());if(!m)continue;
    const [,who,neg,pos,what]=m;
    const verb=neg==='没有'?'有':neg==='不可'?'可以':neg==='禁止'?'允许':neg?.slice(1)??pos;
    const key=`${compact(who)}|${verb}|${compact(what)}`;
    facts.set(key,(facts.get(key)??0)|(neg?1:2));
  }
  return facts;
}
function features(m){
  const text=compact(m.content),grams=new Set();
  const segments=text.length<=600?[text]:[text.slice(0,200),text.slice(Math.floor(text.length/2)-100,Math.floor(text.length/2)+100),text.slice(-200)];
  for(const part of segments){
    const chars=Array.from(part);
    for(let i=1;i<chars.length;i++)grams.add(chars[i-1]+chars[i]);
  }
  return {m,text,grams,numbers:numberFacts(m.content),stances:stanceFacts(m.content)};
}
function conflict(a,b,score){
  for(const [key,x] of a.stances){
    const y=b.stances.get(key);
    if(y&&x!==y&&(x|y)===3)return '相同对象附近出现相反表述，可能是矛盾，也可能是变化。';
  }
  if(score>=.72&&(a.numbers.length||b.numbers.length)&&JSON.stringify(a.numbers)!==JSON.stringify(b.numbers))
    return '相似文本中的数字、日期、时间或符号不同，请核对是否为同一事实。';
  return '';
}
function similarity(a,b){
  if(a.text&&a.text===b.text)return 1;
  if(a.grams.size<5||b.grams.size<5)return 0;
  let overlap=0;
  for(const g of a.grams)if(b.grams.has(g))overlap++;
  // Downweight long memories whose lengths differ materially even if their samples look alike.
  return Math.min(2*overlap/(a.grams.size+b.grams.size),Math.min(a.text.length,b.text.length)/Math.max(a.text.length,b.text.length));
}
function attribution(m){
  const text=normalize(m.content.trim());
  if(/^(?:我(?:和|与)主人|主人(?:和|与)我|我们俩|我们两人|双方)/u.test(text))return 'shared';
  if(/^(?:主人|用户)(?:[的在于会曾已说提想喜不习经总确有最只打需希将从把要、，\s]|$)/u.test(text))return 'owner';
  if(/^(?:自己|我自己|我本人)(?:[的在于会曾已说提想喜不习经总确有最只打需希将从把要、，\s]|$)/u.test(text))return 'self';
  return '';
}
function mergeBlock(keep,dup,pairEdges=[]){
  if(keep.subject!==dup.subject||keep.kind!==dup.kind)return '主体或记忆类型不同，不能归并。';
  if(keep.locked||dup.locked)return '条目已锁定；需先在记忆库解锁。';
  if(!active(keep)||!active(dup))return '只可归并当前有效的条目；请先处理状态。';
  if(keep.kind==='commitment'&&keep.done!==dup.done)return '约定的完成状态不同，不能归并。';
  if(pairEdges.some(e=>e.type==='conflict'||e.type==='supersedes'))return '两条记忆有现存矛盾或替代关系，不能归并。';
  if(tierRank[keep.tier]<tierRank[dup.tier])return '主条目等级较低，请选择等级较高的条目作为主条目。';
  const removed=Object.keys(labels).filter(k=>dup[k]&&!keep[k]);
  if(removed.length)return `主条目缺少保护：${removed.map(k=>labels[k]).join('、')}。请交换主条目或先核对保护设置。`;
  return '';
}

export function analyzeQuality(rows,edges){
  const selected=rows.filter(indexed), byId=new Map(selected.map(m=>[m.id,m]));
  const report={scanned:selected.length,nearScanned:Math.min(selected.length,NEAR_ROWS),totals:{duplicates:0,conflicts:0,attribution:0,sources:0},
    duplicates:[],conflicts:[],attribution:[],sources:[]};
  const push=(group,detail)=>{report.totals[group]++;if(report[group].length<FINDINGS)report[group].push(detail)};
  const pairEdges=new Map(),seen=new Set();
  for(const e of edges){
    if(!byId.has(e.from)||!byId.has(e.to)||!['supersedes','conflict'].includes(e.type))continue;
    const key=pairKey(e.from,e.to),list=pairEdges.get(key)??[];
    if(e.type==='conflict'&&!list.some(x=>x.type==='conflict')){
      push('conflicts',{rows:[brief(byId.get(e.from)),brief(byId.get(e.to))],reason:'两条记忆已被标记为矛盾。',explicit:true});
    }
    list.push(e);pairEdges.set(key,list);
  }
  const exact=new Map(), inverted=new Map(), recent=new Map();
  for(const [index,m] of selected.entries()){
    const expected=attribution(m), missing=[];
    if(expected&&expected!==m.subject)push('attribution',{rows:[brief(m)],expected,reason:'正文开头指向另一主体，请结合说话人和上下文核对。'});
    if(!m.source?.trim())missing.push('未标注来源');
    if(!m.evidence?.trim()&&!m.lastEvidence?.trim())missing.push('没有记录证据摘录');
    if(missing.length)push('sources',{rows:[brief(m)],reason:missing.join('；')});
    if(m.status==='conflict')push('conflicts',{rows:[brief(m)],reason:'条目当前处于冲突状态。',explicit:true});
    const text=compact(m.content);
    // Compare exact normalized text across the entire library, with a small sample per subject and type.
    if(!text)continue;
    const key=sha(text),group=exact.get(key)??new Map(), slot=`${m.subject}/${m.kind}`;
    let a;
    const current=()=>a??=features(m);
    for(const prior of group.values())check(current(),recent.get(prior.id)??features(prior),1);
    if(!group.has(slot))group.set(slot,m);
    exact.set(key,group);
    if(index>=NEAR_ROWS)continue;
    const item=current(), candidates=new Set();
    for(const g of item.grams){
      const prior=inverted.get(g)??[];
      for(const old of prior)if(old.m.subject===m.subject&&old.m.kind===m.kind)candidates.add(old);
      if(prior.length<GRAM_POSTINGS){prior.push(item);inverted.set(g,prior)}
    }
    for(const other of candidates){const score=similarity(item,other);if(score>=.72)check(item,other,score);else if(score>=.42&&conflict(item,other,score))check(item,other,score)}
    recent.set(m.id,item);
  }
  return report;

  function check(a,b,score){
    const key=pairKey(a.m.id,b.m.id);if(seen.has(key))return;seen.add(key);
    if(a.m.subject!==b.m.subject){
      if(score===1)push('attribution',{rows:[brief(a.m),brief(b.m)],reason:'相同正文被分配给不同主体；可能是有意分别记录，请核对。'});
      return;
    }
    if(a.m.kind!==b.m.kind)return;
    const link=pairEdges.get(key)??[], problem=conflict(a,b,score);
    if(link.some(e=>e.type==='conflict'))return;
    if(problem){push('conflicts',{rows:[brief(a.m),brief(b.m)],reason:problem,explicit:false});return}
    const rank=m=>Number(m.pinned)+Number(m.localOnly)+Number(m.sensitive)+Number(m.suppressed)+tierRank[m.tier]*5;
    const order=rank(a.m)>rank(b.m)?[a.m,b.m]:[b.m,a.m];
    if(mergeBlock(...order,link)&&!mergeBlock(order[1],order[0],link))order.reverse();
    push('duplicates',{rows:order.map(brief),score:Math.round(score*100),blocked:mergeBlock(...order,link),
      reason:a.text===b.text?'去除标点和空白后，全文相同。':'文本片段相似，可能存在独有细节，请比较全文。'});
  }
}

export class Quality {
  constructor(store){
    this.store=store;this.db=store.db;this.previews=new Map();
    // The primary can later expire or be purged. Only loss of the original being
    // restored removes this log; retaining an ID is enough to undo without a primary.
    this.db.exec(`CREATE TABLE IF NOT EXISTS quality_merges(
      id TEXT PRIMARY KEY,keep_id TEXT NOT NULL,
      duplicate_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE, merged_at INTEGER NOT NULL,
      merged_hash TEXT NOT NULL, restored_at INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS quality_duplicate_idx ON quality_merges(duplicate_id);`);
  }
  run(action,a={}){
    if(!a||typeof a!=='object'||Array.isArray(a))throw Error('质量面板参数无效');
    switch(action){
      case 'qualityScan':return analyzeQuality(this.store.all(),this.store.edges());
      case 'qualityInspect':return this.store.view(this.raw(a.id));
      case 'qualityPreview':return this.preview(a);
      case 'qualityMerge':return this.merge(a);
      case 'qualityHistory':return this.history(a.offset??0);
      case 'qualityRestore':return this.restore(a);
      default:throw Error('未知的记忆质量操作');
    }
  }
  raw(id){
    if(typeof id!=='string'||!memId.test(id))throw Error('记忆编号无效');
    return this.store.raw(id);
  }
  findKeep(id){
    const row=this.db.prepare('SELECT data FROM memories WHERE id=?').get(id);
    return row&&JSON.parse(row.data);
  }
  edge(keepId,duplicateId){return this.db.prepare("SELECT 1 FROM edges WHERE src=? AND dst=? AND type='supersedes'").get(keepId,duplicateId)}
  pair(keepId,duplicateId){
    if(keepId===duplicateId)throw Error('请选择两条不同的记忆');
    const keep=this.raw(keepId),dup=this.raw(duplicateId);
    const edges=this.db.prepare(`SELECT src AS "from",dst AS "to",type FROM edges
      WHERE src IN (?,?) OR dst IN (?,?) ORDER BY src,dst,type`).all(keepId,duplicateId,keepId,duplicateId);
    const state=[this.store.view(keep),this.store.view(dup)];
    const block=mergeBlock(...state,edges.filter(e=>[keepId,duplicateId].includes(e.from)&&[keepId,duplicateId].includes(e.to)));
    if(block)throw Error(block);
    const a=features(keep),b=features(dup),score=similarity(a,b),problem=conflict(a,b,score);
    if(problem)throw Error(problem);
    if(score<.72)throw Error('未达到本地相似阈值，不提供归并。');
    return {keep,dup,state,edges,score,signature:sha([fingerprint(keep),fingerprint(dup),edges.map(relationsKey)])};
  }
  preview({keepId,duplicateId}){
    const p=this.pair(keepId,duplicateId),token=randomUUID(),now=Date.now();
    for(const [id,x] of this.previews)if(x.expires<=now)this.previews.delete(id);
    while(this.previews.size>=32)this.previews.delete(this.previews.keys().next().value);
    this.previews.set(token,{keepId,duplicateId,signature:p.signature,expires:now+PREVIEW_MS});
    return {token,keep:p.state[0],duplicate:p.state[1],score:Math.round(p.score*100),
      edgeCount:p.edges.length,edges:p.edges.slice(0,50),adds:{from:keepId,to:duplicateId,type:'supersedes'}};
  }
  merge({token,confirm}){
    if(confirm!==true)throw Error('请先预览并明确确认归并。');
    const saved=typeof token==='string'&&this.previews.get(token);
    if(!saved||saved.expires<=Date.now())throw Error('归并预览无效或已过期，请重新预览。');
    this.previews.delete(token);
    return transaction(this.db,()=>{
      const now=Date.now(),p=this.pair(saved.keepId,saved.duplicateId);
      if(p.signature!==saved.signature)throw Error('记录或关联已改变，请重新预览。');
      const next={...p.dup,status:'superseded',updatedAt:now};
      this.store.save(next,p.dup);
      this.db.prepare("INSERT INTO edges VALUES(?,?,'supersedes')").run(p.keep.id,p.dup.id);
      const id=randomUUID();
      this.db.prepare('INSERT INTO quality_merges(id,keep_id,duplicate_id,merged_at,merged_hash) VALUES(?,?,?,?,?)')
        .run(id,p.keep.id,p.dup.id,now,undoFingerprint(this.store.raw(p.dup.id)));
      return {id,keepId:p.keep.id,duplicateId:p.dup.id};
    });
  }
  restoreBlock(log,keep,dup){
    if(log.restored_at)return '此归并已撤销。';
    if(keep?.locked||dup.locked)return '条目已锁定；需先在记忆库解锁。';
    if(dup.status!=='superseded'||undoFingerprint(dup)!==log.merged_hash||(keep&&!this.edge(keep.id,dup.id)))return '原条目或归并关系已另行修改；为避免覆盖现有资料，不能直接撤销。';
    return '';
  }
  history(offset){
    if(!Number.isSafeInteger(offset)||offset<0)throw Error('归并记录页码无效');
    const logs=this.db.prepare('SELECT * FROM quality_merges ORDER BY rowid DESC LIMIT ? OFFSET ?').all(HISTORY_PAGE+1,offset);
    const items=logs.slice(0,HISTORY_PAGE).map(log=>{
      const keep=this.findKeep(log.keep_id),dup=this.store.raw(log.duplicate_id);
      return {id:log.id,keep:keep?brief(this.store.view(keep)):{id:log.keep_id,title:'原主条目已不存在'},duplicate:brief(this.store.view(dup)),mergedAt:log.merged_at,restoredAt:log.restored_at,
        blocked:this.restoreBlock(log,keep,dup)};
    });
    return {items,next:logs.length>HISTORY_PAGE?offset+HISTORY_PAGE:null};
  }
  restore({id,confirm}){
    if(confirm!==true)throw Error('请明确确认撤销归并。');
    if(typeof id!=='string'||!tokenId.test(id))throw Error('归并记录编号无效。');
    return transaction(this.db,()=>{
      const now=Date.now(),log=this.db.prepare('SELECT * FROM quality_merges WHERE id=?').get(id);
      if(!log)throw Error('归并记录不存在。');
      const keep=this.findKeep(log.keep_id),dup=this.store.raw(log.duplicate_id),block=this.restoreBlock(log,keep,dup);
      if(block)throw Error(block);
      this.store.save({...dup,status:'active',updatedAt:now,restoredAt:now},dup);
      this.db.prepare("DELETE FROM edges WHERE src=? AND dst=? AND type='supersedes'").run(log.keep_id,dup.id);
      this.db.prepare('UPDATE quality_merges SET restored_at=? WHERE id=?').run(now,id);
      return {id,keepId:log.keep_id,duplicateId:dup.id};
    });
  }
}
