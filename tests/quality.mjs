import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {defaults} from '../src/config.js';
import {DAY,Store} from '../src/store.js';
import {analyzeQuality,Quality} from '../src/quality.js';

const db=new DatabaseSync(':memory:'),cfg=defaults(),s=new Store(db,()=>cfg);
let q=new Quality(s);
const call=(a,p)=>q.run(a,p);
const admin=(a,p)=>s.run(a,p,true);
const make=(content,x={})=>admin('create',{content,...x});
const preview=(keep,dup)=>call('qualityPreview',{keepId:keep.id,duplicateId:dup.id});
const book=admin('export',{});
const keep=make('主人喜欢在傍晚沿湖岸散步，尤其喜欢雨后的树影。',{title:'湖岸散步',subject:'owner',source:'经本人确认',evidence:'我最喜欢雨后的树影。',tier:'precious',pinned:true});
const dup=make('主人喜欢在傍晚沿湖岸散步，尤其喜欢雨后的树影和湖边鸟鸣。',{title:'湖边鸟鸣',subject:'owner',source:'另一来源',evidence:'湖边的鸟鸣也很动听。',tags:['鸟鸣']});
const note=make('天气预报提示这周湖边降雨。');
const mismatch=make(keep.content,{title:'可能写错归属',subject:'self'});
const negative=make('主人不喜欢在傍晚沿湖岸散步，尤其喜欢雨后的树影。',{subject:'owner'});
const explicit=make('本条等待更多证据以解决冲突。',{status:'conflict'});
const hours=make('习惯工作日晚上在小书房阅读，通常在 20:00 开始。');
const varied=make('习惯工作日晚上在小书房阅读，通常在 21:00 开始。');
const silent=make('我和主人共同整理了书架。',{source:''});
const exact=make('测试两个数字的符号差异：温差为 +10°C。');
const importedId='M0123456789abcdef';
s.save({...s.raw(exact.id),id:importedId,content:'测试两个数字的符号差异：温差为 -10°C。'});
admin('link',{from:dup.id,to:note.id,type:'related'});
admin('link',{from:note.id,to:dup.id,type:'next'});
admin('link',{from:negative.id,to:explicit.id,type:'conflict'});
admin('link',{from:explicit.id,to:negative.id,type:'conflict'});

const exported=()=>{const {exportedAt,...data}=admin('export',{});return data};
const original=exported(), rows=s.all(), edges=s.edges();
const report=call('qualityScan',{});
const has=(group,...ids)=>report[group].some(x=>ids.every(n=>x.rows.some(m=>m.id===n)));
assert.equal(report.scanned,rows.length);
assert(has('duplicates',keep.id,dup.id));
assert(has('conflicts',keep.id,negative.id));
assert(has('conflicts',negative.id,explicit.id));
assert(has('conflicts',hours.id,varied.id));
assert(has('conflicts',exact.id,importedId));
assert(has('attribution',keep.id,mismatch.id));
assert(report.attribution.some(x=>x.expected==='shared'&&x.rows[0].id===silent.id));
assert(report.sources.some(x=>x.rows[0].id===silent.id&&x.reason.includes('来源')&&x.reason.includes('摘录')));
assert(report.conflicts.filter(x=>x.rows.length===2&&x.rows.some(m=>m.id===negative.id)&&x.rows.some(m=>m.id===explicit.id)).length===1);
assert.deepEqual(exported(),original,'scanning never changes database contents');
assert.equal(call('qualityInspect',{id:dup.id}).evidence,dup.evidence);
assert(!Object.hasOwn(report.sources[0].rows[0],'content'),'scan only returns metadata');
assert.throws(()=>call('qualityInspect',{id:'invalid'}),/编号/);
assert.throws(()=>call('qualityScan',[]),/参数/);
assert.throws(()=>call('qualityHistory',{offset:-1}),/页码/);
assert.throws(()=>preview(keep,keep),/不同/);
assert.throws(()=>preview(keep,mismatch),/主体/);
assert.throws(()=>preview(dup,keep),/等级/);
assert.throws(()=>preview(keep,negative),/相反/);
assert.throws(()=>preview(hours,varied),/数字/);
assert.throws(()=>preview(keep,note),/主体|阈值/);
assert.throws(()=>call('qualityMerge',{token:'fake',confirm:true}),/预览/);

let p=preview(keep,dup);
assert.equal(p.score>=72,true);
assert.deepEqual(p.adds,{from:keep.id,to:dup.id,type:'supersedes'});
assert.equal(p.duplicate.content,dup.content);
assert.equal(p.duplicate.source,dup.source);
assert.equal(p.edgeCount,2);
assert.deepEqual(exported(),original,'preview never writes');
assert.throws(()=>call('qualityMerge',{token:p.token,confirm:'true'}),/确认/);
assert.deepEqual(exported(),original,'a truthy value is not explicit confirmation');
admin('link',{from:keep.id,to:note.id,type:'supports'});
assert.throws(()=>call('qualityMerge',{token:p.token,confirm:true}),/关联已改变/);
admin('unlink',{from:keep.id,to:note.id,type:'supports'});
p=preview(keep,dup);
admin('update',{id:dup.id,provider:'本地来源'});
assert.throws(()=>call('qualityMerge',{token:p.token,confirm:true}),/已改变/);

const beforeFailure=exported();
p=preview(keep,dup);
db.exec("CREATE TRIGGER reject_quality BEFORE INSERT ON quality_merges BEGIN SELECT RAISE(ABORT,'test rollback'); END");
assert.throws(()=>call('qualityMerge',{token:p.token,confirm:true}),/test rollback/);
assert.deepEqual(exported(),beforeFailure,'transaction rolls back row, revision and edge');
db.exec('DROP TRIGGER reject_quality');
p=preview(keep,dup);
s.touch([dup.id]);
const oldKeep=s.raw(keep.id),oldDup=s.raw(dup.id);
const merged=call('qualityMerge',{token:p.token,confirm:true});
assert.deepEqual(s.raw(keep.id),oldKeep);
assert.deepEqual(s.raw(dup.id),{...oldDup,status:'superseded',updatedAt:s.raw(dup.id).updatedAt});
assert.equal(s.all().find(m=>m.id===dup.id).status,'superseded');
assert.deepEqual(admin('history',{id:dup.id})[0],oldDup);
assert.deepEqual(s.edges().filter(e=>e.to!==dup.id||e.type!=='supersedes'),edges);
assert(s.edges().some(e=>e.from===keep.id&&e.to===dup.id&&e.type==='supersedes'));
assert.throws(()=>call('qualityMerge',{token:p.token,confirm:true}),/预览/);
assert(!call('qualityScan',{}).duplicates.some(x=>x.rows.some(m=>m.id===dup.id)));
assert.throws(()=>call('qualityRestore',{id:merged.id}),/确认/);

cfg.autoClean=true;cfg.decayEnabled=true;
s.maintain(Date.now()+3650*DAY); // Superseded originals are not subjects of automatic cleanup.
assert.equal(s.raw(dup.id).status,'superseded');
cfg.autoClean=false;cfg.decayEnabled=false;
q=new Quality(s); // A new world instance must find and undo the SQLite record.
assert.equal(call('qualityHistory',{}).items[0].id,merged.id);
admin('update',{id:dup.id,locked:true});
assert.throws(()=>call('qualityRestore',{id:merged.id,confirm:true}),/锁定/);
admin('update',{id:dup.id,locked:false});
const restored=call('qualityRestore',{id:merged.id,confirm:true});
assert.deepEqual(restored,merged);
assert.deepEqual(s.raw(keep.id),oldKeep);
assert.deepEqual(s.raw(dup.id),{...oldDup,updatedAt:s.raw(dup.id).updatedAt,restoredAt:s.raw(dup.id).restoredAt});
assert.deepEqual(s.edges(),edges);
assert(call('qualityHistory',{}).items[0].restoredAt>0);
assert.throws(()=>call('qualityRestore',{id:merged.id,confirm:true}),/已撤销/);

// Existing protections and explicit relationships cannot be bypassed through direct calls.
const guarded=make('每天在傍晚沿湖岸散步记录，尤其喜欢雨后的树影和湖边鸟鸣。',{subject:'owner',localOnly:true,sensitive:true});
assert.throws(()=>preview(keep,guarded),/保护/);
admin('link',{from:keep.id,to:dup.id,type:'conflict'});
assert.throws(()=>preview(keep,dup),/矛盾/);
admin('unlink',{from:keep.id,to:dup.id,type:'conflict'});
const again=call('qualityMerge',{token:preview(keep,dup).token,confirm:true});
admin('update',{id:dup.id,title:'后来单独编辑的原记忆'});
assert.throws(()=>call('qualityRestore',{id:again.id,confirm:true}),/另行修改/);
assert.equal(s.raw(dup.id).title,'后来单独编辑的原记忆');

const primary=make('用于测试清理，到期后应仍可恢复重复条目，以及它的来源与关系。');
const secondary=make('用于测试清理，到期后应仍可恢复重复条目，以及它的来源与关系和历史。');
const pruned=call('qualityMerge',{token:preview(primary,secondary).token,confirm:true});
admin('purge',{id:primary.id});
assert.equal(call('qualityHistory',{}).items[0].keep.title,'原主条目已不存在');
assert.deepEqual(call('qualityRestore',{id:pruned.id,confirm:true}),pruned);
assert.equal(s.raw(secondary.id).status,'active');

// Result limits and exact scan beyond the near-text comparison window.
const synthetic=Array.from({length:520},(_,i)=>({...rows[0],id:`TEST${i}`,title:`合成 ${i}`,subject:'self',content:`数据项${i}`,source:'',evidence:''}));
const late='一张核对用的合成表格，标记内容为不可复用。';
synthetic.push({...synthetic[0],id:'late1',content:late},{...synthetic[0],id:'late2',content:late});
const large=analyzeQuality(synthetic,[]);
assert.equal(large.scanned,522);assert.equal(large.nearScanned,500);
assert.equal(large.sources.length,50);assert.equal(large.totals.sources,522);
assert(large.duplicates.some(x=>x.rows.some(m=>m.id==='late1')&&x.rows.some(m=>m.id==='late2')));
assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
admin('replace',{data:book});
assert.equal(call('qualityHistory',{}).items.length,0,'database replacement cascades merge-history cleanup');
db.close();
console.log('PASS local duplicate/conflict/attribution/source scans, read-only preview, stale guards, transactional merge, protection, recovery, and replacement cleanup');

// Optional direct browser test: exercise the source mount with the existing styles, no bundling or deployment.
if(process.env.SHIYI_QUALITY_BROWSER){
  const {readFileSync}=await import('node:fs');
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch({channel:'msedge',headless:true});
  const local=new DatabaseSync(':memory:'),store=new Store(local,defaults),quality=new Quality(store);
  try{
    const a=store.run('create',{content:'我们俩每天研究本地星图界面，检查深色与浅色布局。',subject:'shared',title:'本地星图',evidence:'测试记录'},true);
    const b=store.run('create',{content:'我们俩每天研究本地星图界面，检查深色与浅色布局和分栏。',subject:'shared',title:'分栏 <img src=x onerror=alert(1)>',evidence:'另一份测试记录'},true);
    const page=await browser.newPage({offline:true,viewport:{width:360,height:780}}),errors=[];
    page.setDefaultTimeout(4500);page.on('pageerror',e=>errors.push(e.message));
    await page.exposeFunction('rpc',(action,args)=>quality.run(action,args));
    const css=readFileSync(new URL('../ui/admin.css',import.meta.url),'utf8'),js=readFileSync(new URL('../ui/quality.js',import.meta.url),'utf8');
    await page.setContent(`<meta charset="utf-8"><style>:root{color-scheme:light dark}body{margin:12px}${css}</style><main class="sy"></main>`);
    await page.evaluate(async source=>{
      const {mountQuality}=await import('data:text/javascript;charset=utf-8,'+encodeURIComponent(source));
      window.qualityTestController=new AbortController();
      mountQuality({root:document.querySelector('main'),signal:window.qualityTestController.signal,call:window.rpc});
    },js);
    const button=name=>page.getByRole('button',{name,exact:true});
    const fitting=async()=>assert((await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth))<=1);
    await page.locator('summary').filter({hasText:'本地星图'}).click();
    await button('预览归并').click();await button('确认归并').waitFor();
    await page.getByText('另一份测试记录',{exact:true}).waitFor();
    assert.equal(await page.locator('img').count(),0);
    assert.equal(store.raw(a.id).status,'active');assert.equal(store.raw(b.id).status,'active');
    await fitting();
    await button('取消归并').click();assert.equal(await button('确认归并').count(),0);
    await button('预览归并').click();
    const initialTitle=await page.getByText(/^保留为主条目 · /).textContent();
    const primary=initialTitle.endsWith(a.title)?b:a,original=primary===a?b:a;
    await button('交换主条目').click();await page.getByText(`保留为主条目 · ${primary.title}`,{exact:true}).waitFor();
    await page.emulateMedia({colorScheme:'dark'});await fitting();
    await button('确认归并').click();await button('撤销归并').waitFor();
    assert.equal(store.raw(original.id).status,'superseded');assert.equal(store.raw(primary.id).status,'active');
    await button('撤销归并').click();await button('取消').click();assert.equal(store.raw(original.id).status,'superseded');
    await button('撤销归并').click();await button('确认撤销归并').click();
    await page.getByText('归并已撤销，原条目已退出替代状态。',{exact:true}).waitFor();
    assert.equal(store.raw(original.id).status,'active');
    await page.evaluate(()=>window.qualityTestController.abort());assert.equal(await page.locator('.sa-page').count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS source browser panel: preview, cancel, swap, confirm, undo, text safety, 360px light/dark, and disposal');
  }finally{try{await browser.close()}finally{local.close()}}
}
