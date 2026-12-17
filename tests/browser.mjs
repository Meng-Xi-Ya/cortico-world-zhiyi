import {chromium} from 'playwright-core';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';import assert from 'node:assert/strict';
import def from '../src/index.js';
const dir=mkdtempSync(join(tmpdir(),'shiyi-browser-')),cfg=def.defaults(),keys=new Map();
const w=def.create({cfg,dataDir:dir,secret:k=>keys.get(k),storeSecret:(k,v)=>keys.set(k,v),persist:p=>Object.assign(cfg,p)});
let b;const errors=[];
try{
  b=await chromium.launch({channel:'msedge',headless:true});
  await w.start({store:{latestCursor:()=>0,range:()=>[]},log:console});
  const ui=w.webUi('zh'),p=await b.newPage({offline:true,viewport:{width:1180,height:850}});p.setDefaultTimeout(4500);p.on('pageerror',e=>errors.push(e.message));
  const panelIds=['library','owner','quality','logs','jobs','model','settings'];
  assert.deepEqual(ui.panels.map(({id})=>id).sort(),[...panelIds].sort());
  for(const [field,value] of Object.entries(cfg))if(typeof value==='boolean')assert.equal(value,false,field+' must default to off');
  const ids=[];
  for(const [kind,tier,title,content,subject] of [
   ['experience','precious','第一次共同设计记忆库','一起梳理了记忆从形成到淡忘的过程，也讨论了哪些经历值得长期保留。','shared'],
   ['preference','important','偏爱黑白灰的界面','喜欢清晰的卡片布局和简洁的层次，小屏上也要方便使用。','owner'],
  ['commitment','normal','下次去湖边看枫叶','约好天气放晴后，一起去湖边看看秋天的枫叶。'],
  ['self','normal','第一次整理记忆','把近期经历和待办分开，回顾时不再重复记录。'],
  ['emotion','normal','傍晚的雨声','窗外细雨落在树叶上，心情渐渐安定下来。'],
  ['profile','important','开始练习摄影','最近开始学习构图，经常在傍晚带相机出门。']
  ])ids.push((await w.invoke('create',{kind,tier,title,content,...(subject&&{subject}),tags:['示例']})).id);
 await w.invoke('link',{from:ids[1],to:ids[0],type:'related'});await w.invoke('search',{query:'枫叶'});
 await p.exposeFunction('rpc',(panel,method,args)=>ui.invoke(panel,method,args));
 const css=readFileSync(new URL('../dist/webui.css',import.meta.url),'utf8'),js=readFileSync(new URL('../dist/webui.js',import.meta.url),'utf8');
 await p.setContent(`<meta charset="utf-8"><style>:root{color-scheme:light dark}body{margin:18px;background:light-dark(#f6f6f6,#121212);font:14px/1.5 'Microsoft YaHei',sans-serif}button,input,textarea,select{font:inherit}*{box-sizing:border-box}${css}</style><main></main>`);
 await p.evaluate(async src=>{const plugin=(await import('data:text/javascript;charset=utf-8,'+encodeURIComponent(src))).default;let ctl,view;window.openTab=async id=>{ctl?.abort();view?.dispose();ctl=new AbortController();const root=document.querySelector('main');root.replaceChildren();view=await plugin.panels[id].mount({root,signal:ctl.signal,invoke:(m,a)=>window.rpc(id,m,a)})}},js);
  const tab=async id=>{
    await p.evaluate(k=>window.openTab(k),id);
    if(id==='owner')await p.getByRole('button',{name:'编辑档案'}).waitFor();
    else await p.locator(id==='library'?'.sl-graph svg':'.sy-card').first().waitFor();
  };
  const check=async id=>{for(const width of [360,1180]){await p.setViewportSize({width,height:850});const overflow=await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth);assert(overflow<=1,id+' overflow '+overflow)}};
  const name=key=>p.locator(`[name="${key}"]`),feature=key=>p.locator(`[data-feature="${key}"]`);
  const button=label=>p.getByRole('button',{name:label,exact:true});
  const plain=text=>p.getByText(text,{exact:true});
  const saved=()=>plain('已自动保存').waitFor();
  for(const [label,target] of [['稍后设置',''],['前往模型设置','model'],['前往系统设置','settings']]){
    w.setMeta('upgrade:0.2.0',JSON.stringify({memories:42,edges:8,revisions:50,owner:1}));
    await tab('quality');const dialog=p.locator('.sy-upgrade');await dialog.waitFor();
    for(const phrase of ['0.2.0 有哪些变化','为什么要迁移','shiyi-public 改为 zhiyi','未随记忆库一起迁移'])assert((await dialog.innerText()).includes(phrase));
    assert.deepEqual(await dialog.locator('dd').allTextContents(),['42','8','50','1']);
    await p.setViewportSize({width:360,height:660});assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth));
    await button(label).click();await dialog.waitFor({state:'detached'});
    if(target)await p.waitForFunction(t=>decodeURIComponent(location.hash)==='#/provider/world:zhiyi/'+t,target);
    assert.equal(w.getMeta('upgrade:0.2.0'),undefined);
  }
  await p.setViewportSize({width:1180,height:850});
  await tab('library');await check('library');assert.equal(await p.locator('[data-view]').count(),2);await button('列表').click();
  for(const [subject,count] of [['owner',1],['shared',1],['self',4],['',6]]){
    await p.getByLabel('记忆主体',{exact:true}).selectOption(subject);
    assert.equal(await p.locator('.sl-line').count(),count,subject+' filter');
  }
  if(process.env.SHIYI_PREVIEW)await p.screenshot({path:join(process.env.SHIYI_PREVIEW,'library.png'),fullPage:true});
  for(const v of ['list','graph','list']){
    await p.locator(`[data-view=${v}]`).click();await check(v);
    if(v!=='graph')continue;
    await p.locator('.sl-graph svg').first().waitFor();
    assert.equal(await p.locator('.sl-core').count(),2);
    assert.equal(await p.locator('.sl-belongs').count(),7);
    const motion=p.getByLabel('星图动效',{exact:true});
    const checkMotion=async mode=>p.locator(`.sl-graph[data-motion-effective="${mode}"]`).waitFor();
    await p.emulateMedia({reducedMotion:'no-preference'});
    await checkMotion('gentle');await motion.selectOption('immersive');await checkMotion('immersive');
    await p.emulateMedia({reducedMotion:'reduce'});await checkMotion('static');
    await p.emulateMedia({reducedMotion:'no-preference'});await checkMotion('immersive');
    await motion.selectOption('static');await checkMotion('static');await motion.selectOption('gentle');
    await button('播放回看').click();await button('暂停回看').click();await button('回到全部时间').click();
    for(const core of await p.locator('.sl-core').all()){await core.click();await button('关闭').click()}
    if(process.env.SHIYI_PREVIEW)await p.screenshot({path:join(process.env.SHIYI_PREVIEW,'graph.png'),fullPage:true});
    // Headless Edge has no native titlebar; exercise the fallback and host CSS height contract.
    const overlay=p.locator('dialog.sl-graph-overlay[open]'),exit=button('退出全屏');
    for(const [width,hostHeight] of [[1180,0],[1180,64],[360,64]]){
      const titlebar=hostHeight||36;
      if(hostHeight)await p.evaluate(height=>document.documentElement.style.setProperty('--titlebar-height',height+'px'),hostHeight);
      await p.setViewportSize({width,height:850});await button('全屏').click();await overlay.waitFor();
      for(const control of [overlay,overlay.locator('.sl-graphbar'),exit]){
        const rect=await control.boundingBox();
        assert(rect&&rect.y>=titlebar&&rect.x>=0&&rect.x+rect.width<=width,`fullscreen control must clear ${titlebar}px titlebar at ${width}px: ${JSON.stringify(rect)}`);
      }
      if(width===1180){const r=await overlay.getByText('重置',{exact:true}).boundingBox(),e=await exit.boundingBox();assert(r.x+r.width<=e.x&&Math.abs(r.y+r.height/2-e.y-e.height/2)<2);await exit.click()}else await p.keyboard.press('Escape');
      await overlay.waitFor({state:'hidden'});await button('全屏').waitFor();
    }
    await p.evaluate(()=>document.documentElement.style.removeProperty('--titlebar-height'));
  }
  await button('＋ 新建记忆').click();assert.equal(await name('subject').inputValue(),'self');
  const memory='模拟数据 <img src=x onerror=alert(1)>';
  await p.getByPlaceholder('写下一件值得记住的事…').fill(memory);await button('保存').click();
  await p.locator('dialog .sl-actions').waitFor();assert.equal(await p.locator('dialog img').count(),0);
  assert.equal((await w.invoke('list',{})).rows.find(m=>m.content===memory)?.subject,'self');await p.keyboard.press('Escape');

  const approve='采纳后的名字 <img src=x onerror=alert(1)>';
  const reject='不采用的名字';
  w.store.run('ownerSuggest',{patch:{displayName:approve}});w.store.run('ownerSuggest',{patch:{displayName:reject}});
  await tab('owner');await check('owner');assert.equal(await p.getByText(/^(时区|相识时间|初识时间)$/).count(),0);await button('编辑档案').click();
  assert.equal(await p.locator('.sl-owner-form :is([name=timezone],[name=metAt])').count(),0);
  const ownerForm=p.locator('.sl-owner-form');await ownerForm.locator('[name=displayName]').fill('手动填写的名字');
  await button('保存档案').click();await plain('已保存档案').waitFor();
  assert.equal((await w.invoke('ownerRead',{})).displayName,'手动填写的名字');
  const queue=p.locator('.sl-owner-suggestion');
  assert.equal(await queue.count(),2,await p.locator('.sl-owner').innerText());
  const suggestion=text=>queue.filter({hasText:text});
  assert.equal(await suggestion(reject).count(),1,JSON.stringify(await queue.allTextContents()));
  assert.match(await suggestion(reject).innerText(),/手动填写的名字/);
  await suggestion(reject).getByRole('button',{name:'拒绝此条'}).click();await plain('已拒绝建议').waitFor();
  assert.equal(await suggestion(reject).count(),0);assert.equal((await w.invoke('ownerRead',{})).displayName,'手动填写的名字');
  await suggestion(approve).getByRole('button',{name:'采纳此条'}).click();await plain('已采纳建议').waitFor();
  assert.equal(await suggestion(approve).count(),0);assert.equal((await w.invoke('ownerRead',{})).displayName,approve);
  await plain(approve).waitFor();assert.equal(await p.locator('main img').count(),0);

  for(const id of ['quality','logs','jobs','model','settings']){
    await tab(id);await check(id);
    if(id==='settings'){
      const a=await name('reminisceEnabled').boundingBox(),b=await name('reminisceDaily').boundingBox();
      assert(Math.abs(a.y+a.height/2-b.y-b.height/2)<2,JSON.stringify([a,b]));
    }
    if(id==='model'){
      for(const key of ['embeddingEnabled','autoIndex'])assert.equal(await name(key).isChecked(),false,key);
      assert.equal(await name('model').inputValue(),'');assert.equal(await name('baseUrl').inputValue(),'');
      await name('baseUrl').fill('https://invalid.example/v1');await name('model').fill('test');
      await name('model').blur();await saved();
      const keyInput=p.getByLabel('接口密钥',{exact:true});await keyInput.fill('FAKE-test-key');
      await button('保存密钥').first().click();await plain('密钥已绑定当前接口').waitFor();assert.equal(await keyInput.inputValue(),'');
      await name('autoIndex').check();await saved();assert.equal(cfg.autoIndex,true);assert.equal(cfg.embeddingEnabled,false);
      assert.match(await feature('autoIndex').innerText(),/需开启向量检索$/);
      await name('autoIndex').uncheck();await saved();
      assert.equal(await name('rerankEnabled').isChecked(),false);
      await name('rerankUrl').fill('https://rank.invalid/v1/rerank/');await name('rerankModel').fill('test-rank');await name('rerankModel').blur();await saved();
      const rankKey=p.getByLabel('重排序接口密钥',{exact:true});await rankKey.fill('FAKE-ranker');
      await button('保存密钥').last().click();await plain('重排序密钥已绑定当前接口').waitFor();assert.equal(await rankKey.inputValue(),'');
      assert.equal(cfg.rerankUrl,'https://rank.invalid/v1/rerank/');
      for(const k of ['embeddingEnabled','rerankEnabled']){await name(k).click();await button('确认开启').click();await saved();assert.equal(cfg[k],true)}
      for(const k of ['model','baseUrl','provider','rerankModel','rerankUrl'])assert(await name(k).isEnabled());
      await name('rerankModel').fill('next-rank');await name('rerankModel').blur();await saved();
      assert(!await name('rerankEnabled').isChecked()&&await name('embeddingEnabled').isChecked());
      await name('model').fill('next-vector');await name('model').blur();await saved();
      assert(!await name('embeddingEnabled').isChecked());await plain('请重新开启向量检索，并重建或自动补齐向量索引。').waitFor();
    }
  }
  const permissions=['memoryRead','memoryWrite','memoryManage','ownerRead','ownerSuggest'];
  await p.getByLabel('个人资料',{exact:true}).waitFor();
  for(const key of [...permissions,'autoRecall','scheduleEnabled','reflectionEnabled','reminisceEnabled','decayEnabled','autoClean','backupEnabled'])assert.equal(await name(key).isChecked(),false,key);
  for(const key of ['proactiveWrite','requestWrite','qqEnabled','qqTimeoutMs','readArchive','qqSemantic'])assert.equal(await name(key).count(),0,key);
  await p.getByLabel('启用记忆注入',{exact:true}).check();await saved();assert.equal(cfg.autoRecall,true);assert.equal(cfg.memoryRead,false);
  await name('scheduleEnabled').check();await saved();assert.match(await feature('schedule').innerText(),/需开启读取记忆$/);
  await name('memoryRead').check();await saved();assert.equal(cfg.memoryRead,true);assert.match(await feature('schedule').innerText(),/所需开关已全部开启$/);
  assert.match(await feature('scheduleWrite').innerText(),/需开启写入记忆$/);
  await name('memoryWrite').check();await saved();assert.equal(cfg.memoryWrite,true);assert.match(await feature('scheduleWrite').innerText(),/所需开关已全部开启$/);
  await name('ownerSuggest').check();await saved();assert.equal(cfg.ownerSuggest,true);assert.equal(cfg.ownerRead,false);
  for(const key of ['memoryManage','ownerRead']){await name(key).check();await saved();assert.equal(cfg[key],true,key)}
  await name('recallLimit').fill('6');await name('recallLimit').blur();await saved();assert.equal(cfg.recallLimit,6);
  await name('reminisceEnabled').click();await button('确认开启').waitFor();assert.equal(cfg.reminisceEnabled,false);
  await name('recallLimit').fill('8');await name('recallLimit').blur();await plain('待保存 1 项').waitFor();assert.equal(cfg.recallLimit,8);
  await button('取消').click();await saved();assert.equal(await name('reminisceEnabled').isChecked(),false);
  await name('reminisceEnabled').click();await button('确认开启').click();await saved();assert.equal(cfg.reminisceEnabled,true);
  await name('memoryRead').uncheck();await saved();assert.match(await feature('reminisce').innerText(),/需开启读取记忆$/);
  assert.match(await feature('scheduleWrite').innerText(),/需开启读取记忆$/);
  const data=await w.invoke('export',{});data.owner.preferredName='建议填写的称呼';
  await p.getByLabel('选择织忆文件').setInputFiles({name:'fixture.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
  await plain('预计新增 0 条记忆，跳过 7 条；导入 1 个主人档案字段、0 条档案建议。').waitFor();
  assert.equal((await w.invoke('ownerRead',{})).preferredName,'');
  await p.emulateMedia({colorScheme:'dark'});for(const id of ['library','owner','settings']){await tab(id);await check(id+' dark')}
  assert.deepEqual(errors,[]);console.log('PASS seven panels; graph/list and fullscreen titlebar clearance; subject filters/default; owner edit and review; 360/1180 light/dark; key, permissions, autosave and import preview');
}finally{try{await b?.close()}finally{try{await w.stop()}finally{rmSync(dir,{force:true,recursive:true})}}}
