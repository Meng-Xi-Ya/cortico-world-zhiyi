import {chromium} from 'playwright-core';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';import assert from 'node:assert/strict';
import def from '../src/index.js';
const dir=mkdtempSync(join(tmpdir(),'shiyi-browser-')),cfg=def.defaults(),keys=new Map();
const persist=patch=>{Object.assign(cfg,patch);writeFileSync(join(dir,'config.json'),JSON.stringify({worlds:{zhiyi:cfg}}))};
persist({enabled:true});
const w=def.create({cfg,botDir:dir,dataDir:dir,secret:k=>keys.get(k),storeSecret:(k,v)=>keys.set(k,v),persist});
let b;const errors=[];
try{
  b=await chromium.launch({channel:'msedge',headless:true});
  await w.start({store:{latestCursor:()=>0,range:()=>[]},log:console});
  const ui = w.webUi('zh');
  const timezoneId = 'America/Los_Angeles';
  const p = await b.newPage({ offline: true, timezoneId, viewport: { width: 1180, height: 850 } });
  p.setDefaultTimeout(4500);
  p.on('pageerror', e => errors.push(e.message));
  assert.equal(await p.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone), timezoneId);
  const panelIds=['library','owner','quality','settings','model','logs'];
  assert.deepEqual(ui.panels.map(({id})=>id).sort(),[...panelIds].sort());
  const newDefaults = ['memoryRead','memoryWrite','memoryManage','reminderEnabled'];
  for(const [field,value] of Object.entries(w.cfg))if(typeof value==='boolean')assert.equal(value,newDefaults.includes(field),field+' default');
  const ids=[];
  for(const [kind,tier,title,content,subject] of [
   ['experience','precious','第一次共同设计记忆库','一起梳理了记忆从形成到淡忘的过程，也讨论了哪些经历值得长期保留。','shared'],
   ['preference','important','偏爱黑白灰的界面','喜欢清晰的卡片布局和简洁的层次，小屏上也要方便使用。','owner'],
  ['commitment','normal','下次去湖边看枫叶','约好天气放晴后，一起去湖边看看秋天的枫叶。'],
  ['self','normal','第一次整理记忆','把近期经历和待办分开，回顾时不再重复记录。'],
  ['emotion','normal','傍晚的雨声','窗外细雨落在树叶上，心情渐渐安定下来。'],
  ['profile','important','开始练习摄影','最近开始学习构图，经常在傍晚带相机出门。']
   ]) {
     const times = subject === 'shared' ? {
       occurredAt: Date.parse('2024-01-01T16:01:02.345Z'),
       expiresAt: Date.parse('2099-01-01T16:03:00.678Z'),
     } : {};
     ids.push((await w.invoke('create', { kind, tier, title, content, ...(subject && { subject }),
       ...times, tags: ['示例'] })).id);
   }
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
  {
    w.setMeta('upgrade:0.2.0',JSON.stringify({memories:42,edges:8,revisions:50,owner:1}));
    const previous = w.getMeta('upgrade:0.2.0');
    await p.setViewportSize({ width: 360, height: 660 });
    await tab('quality');
    await check('quality');
    await p.getByText(/近似比较已覆盖全部 6 条/).waitFor();
    await button('完整扫描').click();
    await plain('本地检查已更新。').waitFor();
    await button('快速检查').waitFor();
    assert.equal(await p.locator('.sy-upgrade, dialog[open]').count(), 0);
    assert.equal(w.getMeta('upgrade:0.2.0'), previous);
  }
  await p.setViewportSize({width:1180,height:850});
  await tab('library');await check('library');assert.equal(await p.locator('[data-view]').count(),2);await button('列表').click();
  const search = p.getByLabel('搜索记忆、标签或编号');
  const titles = p.locator('.sl-line .sl-name');
  const compose = (field, text) => field.evaluate((el, value) => {
    el.dispatchEvent(new CompositionEvent('compositionstart'));
    el.value = value;
    el.dispatchEvent(new InputEvent('input', { isComposing: true }));
  }, text);
  const commit = (field, text) => field.evaluate((el, value) => {
    el.value = value;
    el.dispatchEvent(new CompositionEvent('compositionend', { data: value }));
    el.dispatchEvent(new InputEvent('input'));
  }, text);
  await p.evaluate(() => {
    const original = window.rpc;
    window.rpc = (panel, method, args) => {
      if (method !== 'search') return original(panel, method, args);
      return new Promise(resolve => {
        window.releaseSearch = () => {
          delete window.releaseSearch;
          resolve({ rows: [] });
        };
      });
    };
  });
  await search.fill('示例');
  await button('相关检索').click();
  await compose(search, 'feng');
  await p.evaluate(() => window.releaseSearch());
  await p.waitForTimeout(230);
  assert.equal(await titles.count(), 6);
  await commit(search, '枫叶');
  await p.locator('.sl-results:not([inert])').waitFor();
  assert.deepEqual(await titles.allTextContents(), ['下次去湖边看枫叶']);
  await button('相关检索').click();
  await button('星图').click();
  await p.evaluate(() => window.releaseSearch());
  await button('列表').click();
  assert.deepEqual(await titles.allTextContents(), ['下次去湖边看枫叶']);
  assert.equal(await p.locator('.sl-library > .sl-notice').innerText(), '');
  await search.fill('雨声');
  await search.fill('摄影');
  await p.locator('.sl-results:not([inert])').waitFor();
  assert.deepEqual(await titles.allTextContents(), ['开始练习摄影']);
  await search.fill('雨声');
  await search.clear();
  assert.equal(await titles.count(), 6);
  const kindLabels = await p.getByLabel('类型', { exact: true }).evaluate((select) =>
    Object.fromEntries([...select.options].filter(o => o.value).map(o => [o.value, o.textContent]))
  );
  assert.deepEqual(Object.keys(kindLabels), Object.keys(w.cfg.halfLives));
  assert.equal(kindLabels.preference, '喜好习惯');
  assert.equal(kindLabels.commitment, '待办约定');
  assert.equal(kindLabels.self, '自我经历');
  const allOnPage = p.getByRole('checkbox', { name: '本页全选' });
  const selectedRows = p.locator('.sl-entry input:checked');
  const firstRow = p.getByRole('checkbox', { name: '选择 第一次共同设计记忆库', exact: true });
  assert.equal(await p.locator('.sl-entry .sl-line').count(), 6);
  assert(await button('归档所选 (0)').isDisabled());
  const originalRow = await firstRow.elementHandle();
  await firstRow.click();
  assert(await originalRow.evaluate(el => el.isConnected && document.activeElement === el));
  assert(await allOnPage.evaluate(el => el.indeterminate));
  assert(await firstRow.isChecked());
  assert(await button('归档所选 (1)').isEnabled());
  await button('星图').click();
  assert.equal(await p.locator('.sl-entry').count(), 0);
  await button('列表').click();
  assert(await firstRow.isChecked());
  const toggle = await allOnPage.elementHandle();
  await allOnPage.click();
  assert(await toggle.evaluate(el => el.isConnected && document.activeElement === el));
  assert.equal(await selectedRows.count(), 6);
  assert(await button('归档所选 (6)').isEnabled());
  await allOnPage.click();
  assert.equal(await selectedRows.count(), 0);
  assert(await button('归档所选 (0)').isDisabled());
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
    const membership = p.locator('.sl-belongs');
    assert.equal(await membership.count(), 4);
    assert.equal(await p.locator('.sl-edge').count(), 1);
    const motion=p.getByLabel('星图动效',{exact:true});
    const checkMotion=async mode=>p.locator(`.sl-graph[data-motion-effective="${mode}"]`).waitFor();
    await p.emulateMedia({reducedMotion:'no-preference'});
    await checkMotion('gentle');await motion.selectOption('immersive');await checkMotion('immersive');
    await p.emulateMedia({reducedMotion:'reduce'});await checkMotion('static');
    await p.emulateMedia({reducedMotion:'no-preference'});await checkMotion('immersive');
    await motion.selectOption('static');await checkMotion('static');await motion.selectOption('gentle');
    await button('播放回看').click();await button('暂停回看').click();await button('回到全部时间').click();
    for (const core of await p.locator('.sl-core').all()) {
      const self = await core.evaluate(el => el.classList.contains('sl-core-self'));
      await core.hover();
      await p.locator('.sl-tooltip:visible').waitFor({ timeout: 1000 });
      assert.equal(await membership.count(), self ? 7 : 4);
      assert.equal(await p.locator('.sl-edge').count(), 1);
      await core.click();
      await button('关闭').click();
      await p.mouse.move(0, 0);
      assert.equal(await membership.count(), 4);
    }
    await motion.selectOption('static');
    const sharedStar = p.locator('.sl-node[aria-label="第一次共同设计记忆库"]');
    await sharedStar.locator('circle').last().hover();
    assert.equal(await membership.count(), 4);
    await sharedStar.locator('circle').last().click();
    await button('关闭').click();
    await p.mouse.move(0, 0);
    assert.equal(await membership.count(), 4);
    const ownerStar = p.locator('.sl-node[aria-label="偏爱黑白灰的界面"]');
    await ownerStar.locator('circle').last().hover();
    assert.equal(await membership.count(), 4);
    await ownerStar.press('Enter');
    await button('关闭').click();
    await motion.focus();
    await p.mouse.move(0, 0);
    assert.equal(await membership.count(), 4);
    await motion.selectOption('gentle');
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
   const occurrence = p.getByLabel('发生时间（北京时间）', { exact: true });
   const expiration = p.getByLabel('到期时间（北京时间）', { exact: true });
   await occurrence.fill('2024-01-02T00:05:06');
   await expiration.fill('2099-01-02T00:07');
   await p.getByPlaceholder('写下一件值得记住的事…').fill(memory);await button('保存').click();
   await p.locator('dialog .sl-actions').waitFor();assert.equal(await p.locator('dialog img').count(),0);
   const created = (await w.invoke('list', {})).rows.find(m => m.content === memory);
   assert.equal(created?.subject, 'self');
   assert.equal(created.occurredAt, Date.parse('2024-01-01T16:05:06Z'));
   assert.equal(created.expiresAt, Date.parse('2099-01-01T16:07:00Z'));
   await p.keyboard.press('Escape');

   await p.locator('.sl-name').and(plain('第一次共同设计记忆库')).click();
   const detail = p.locator('dialog[open]');
   await detail.getByText(/2024\/01\/02\s+00:01（北京时间）/).waitFor();
   await detail.getByText(/2099\/01\/02\s+00:03（北京时间）/).waitFor();
   await button('编辑').click();
   assert.equal(await occurrence.inputValue(), '2024-01-02T00:01:02');
   assert.match(await expiration.inputValue(), /^2099-01-02T00:03(?::00)?$/);
   await p.getByLabel('摘要', { exact: true }).fill('透过编辑摘要验证时间精度');
   await button('保存').click();
   await detail.locator('.sl-actions').waitFor();
   const edited = (await w.invoke('list', {})).rows.find(m => m.id === ids[0]);
   assert.equal(edited.summary, '透过编辑摘要验证时间精度');
   assert.equal(edited.occurredAt, Date.parse('2024-01-01T16:01:02.345Z'));
   assert.equal(edited.expiresAt, Date.parse('2099-01-01T16:03:00.678Z'));
   await p.keyboard.press('Escape');

  const approve='采纳后的名字 <img src=x onerror=alert(1)>';
  const reject='不采用的名字';
  w.store.run('ownerSuggest',{patch:{displayName:approve}});w.store.run('ownerSuggest',{patch:{displayName:reject}});
  await tab('owner');await check('owner');assert.equal(await p.getByText(/^(时区|相识时间|初识时间)$/).count(),0);await button('编辑档案').click();
  assert.equal(await p.locator('.sl-owner-form :is([name=timezone],[name=metAt])').count(),0);
  const ownerForm=p.locator('.sl-owner-form');await ownerForm.locator('[name=displayName]').fill('手动填写的名字');
  await button('保存档案').click();await plain('已保存档案').waitFor();
  assert.equal((await w.invoke('ownerRead',{})).displayName,'手动填写的名字');
  const ownerSearch = p.getByLabel('搜索可用记忆（仅本地）');
  const choices = p.locator('.sl-owner select option');
  await compose(ownerSearch, 'hei');
  await p.waitForTimeout(230);
  assert.equal(await choices.count(), 3);
  await commit(ownerSearch, '黑白灰');
  await p.waitForFunction(() => document.querySelectorAll('.sl-owner select option').length === 2);
  assert.match(await choices.last().innerText(), /黑白灰/);
  await ownerSearch.clear();
  assert.equal(await choices.count(), 3);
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

  for(const id of ['quality','logs','model','settings']){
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
      await name('autoIndex').check();await saved();assert.equal(cfg.autoIndex,true);assert.equal(w.cfg.embeddingEnabled,false);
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
  assert(await name('decayEnabled').isVisible());
  assert(!await name('graceDays').isVisible());
  assert(!await name('halfLives.experience').isVisible());
  await plain('高级设置 · 遗忘速度').click();
  assert.equal(await name('graceDays').inputValue(),'14');
  assert.equal(await name('halfLives.experience').inputValue(),'30');
  const halfLife = name('halfLives.experience');
  await halfLife.fill('45');await halfLife.blur();await saved();
  assert.equal(w.cfg.halfLives.experience,45);
  assert.equal(w.cfg.halfLives.preference,60);
  assert.equal(w.cfg.decayEnabled,false);
  await p.getByLabel('个人资料',{exact:true}).waitFor();
  for (const [kind, label] of Object.entries(kindLabels)) {
    const field = p.getByLabel(label, { exact: true });
    assert.equal(await field.getAttribute('name'), `halfLives.${kind}`);
  }
  for(const key of [...permissions,'autoRecall','scheduleEnabled','dailyReflectionEnabled','reminisceEnabled','decayEnabled','autoClean','backupEnabled'])assert.equal(await name(key).isChecked(),newDefaults.includes(key),key);
  await plain('高级设置 · 遗忘速度').click();
  assert(!await halfLife.isVisible());
  assert(await name('decayEnabled').isVisible());
  await plain('高级设置 · 遗忘速度').click();
  assert.equal(await halfLife.inputValue(),'45');
  await plain('高级设置 · 遗忘速度').click();
  for(const key of ['memoryRead','memoryWrite','memoryManage']){
    await name(key).uncheck();await saved();assert.equal(cfg[key],false);
    if(key==='memoryRead')assert(await name('memoryWrite').isChecked());
  }
  for(const key of ['proactiveWrite','requestWrite','qqEnabled','qqTimeoutMs','readArchive','qqSemantic'])assert.equal(await name(key).count(),0,key);
  await p.getByLabel('启用记忆注入',{exact:true}).check();await saved();assert.equal(cfg.autoRecall,true);assert.equal(cfg.memoryRead,false);
  await name('scheduleEnabled').check();await saved();assert.match(await feature('schedule').innerText(),/需开启读取记忆$/);
  await name('memoryRead').check();await saved();assert.equal(cfg.memoryRead,true);assert.match(await feature('schedule').innerText(),/所需开关已全部开启$/);
  assert.match(await feature('scheduleWrite').innerText(),/需开启写入记忆$/);
  await name('memoryWrite').check();await saved();assert.equal(cfg.memoryWrite,true);assert.match(await feature('scheduleWrite').innerText(),/所需开关已全部开启$/);
  await name('ownerSuggest').check();await saved();assert.equal(cfg.ownerSuggest,true);assert.equal(w.cfg.ownerRead,false);
  for(const key of ['memoryManage','ownerRead']){await name(key).check();await saved();assert.equal(cfg[key],true,key)}
  await name('recallLimit').fill('6');await name('recallLimit').blur();await saved();assert.equal(cfg.recallLimit,6);
  await name('reminisceEnabled').click();await button('确认开启').waitFor();assert.equal(w.cfg.reminisceEnabled,false);
  await name('recallLimit').fill('8');await name('recallLimit').blur();await plain('待保存 1 项').waitFor();assert.equal(cfg.recallLimit,8);
  await button('取消').click();await saved();assert.equal(await name('reminisceEnabled').isChecked(),false);
  await name('reminisceEnabled').click();await button('确认开启').click();await saved();assert.equal(cfg.reminisceEnabled,true);
  await name('memoryRead').uncheck();await saved();assert.match(await feature('reminisce').innerText(),/需开启读取记忆$/);
  assert.match(await feature('scheduleWrite').innerText(),/需开启读取记忆$/);
  const data=await w.invoke('export',{});data.owner.preferredName='建议填写的称呼';
  await p.getByLabel('选择织忆文件').setInputFiles({name:'fixture.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
  await plain('预计新增 0 条记忆，跳过 7 条；导入 1 个主人档案字段、0 条档案建议。').waitFor();
  await p.getByText(/^关联：新增 \d+ 条，重复 \d+ 条，冲突跳过 \d+ 条。$/).waitFor();
  assert.equal((await w.invoke('ownerRead',{})).preferredName,'');
  const originalFetch = globalThis.fetch;
  const sent = [];
  let failEmbedding = false;
  globalThis.fetch = async (url, options) => {
    const { input } = JSON.parse(options.body);
    sent.push(...input);
    if (failEmbedding) return new Response(null, { status: 503 });
    return Response.json({ data: input.map((_, index) => ({ index, embedding: [1, 0, 0] })) });
  };
  try {
    const rebuild = button('重建向量');
    const backupSelect = p.getByLabel('选择备份', { exact: true });
    const restore = async (backupName) => {
      await backupSelect.selectOption(backupName);
      await button('恢复备份').click();
      await button('确认恢复备份').click();
      await button('恢复备份').waitFor();
      await plain('已恢复所选备份').waitFor();
    };
    await w.invoke('saveSettings', { embeddingEnabled: true, autoIndex: false });
    await w.invoke('purge', { id: ids[2] });
    await tab('model');
    const confirmRebuild = button('确认重建向量');
    await rebuild.click();
    await p.getByText(/发送全库 6 条.*可能产生费用/).waitFor();
    await button('取消').click();
    assert.deepEqual(sent, []);
    await rebuild.click();
    await confirmRebuild.waitFor();
    await w.invoke('update', { id: ids[0], summary: '编辑后的合成摘要' });
    await confirmRebuild.click();
    await p.getByText(/重建内容已变化/).waitFor();
    assert.deepEqual(sent, []);
    failEmbedding = true;
    await rebuild.click();
    await confirmRebuild.click();
    await p.getByText(/^未全部完成 · 已索引 0 · 待处理 6/).waitFor();
    assert.equal(sent.length, 6);
    sent.length = 0;
    failEmbedding = false;
    await rebuild.click();
    await confirmRebuild.click();
    await plain('重建完成 · 已索引 6 · 待处理 0').waitFor();
    const initial = await w.invoke('vectorStatus', {});
    assert.equal(initial.indexed, 6);
    assert.equal(sent.length, 6);
    sent.length = 0;
    await tab('settings');
    const reminderNotice = p.locator('.sa-data-group > .sa-bar + .sy-hint > strong').and(
      plain('备份不含提醒计划和提醒日志，恢复备份或清空数据后，两者都会被删除，无法从备份找回。')
    );
    await reminderNotice.waitFor();
    assert.deepEqual(await reminderNotice.evaluate(el =>
      [...el.parentElement.previousElementSibling.querySelectorAll('button')].map(b => b.textContent)
    ), ['立即备份', '恢复备份']);
    assert(await reminderNotice.evaluate(el => Number(getComputedStyle(el).fontWeight) >= 700));
    await p.getByLabel('选择织忆文件').setInputFiles({
      name: 'append.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
    });
    await p.getByText(/^预计新增 1 条记忆，跳过 6 条/).waitFor();
    assert.equal(await rebuild.count(), 0);
    await button('导入数据').click();
    await button('确认导入数据').click();
    await p.getByText(/^已新增 1 条记忆/).waitFor();
    await p.getByText(/^全库还有 1 条记忆待索引。.*全部 7 条/).waitFor();
    await check('index notice');
    await rebuild.click();
    await p.getByText(/发送全库 7 条.*可能产生费用/).waitFor();
    await button('取消').click();
    assert.deepEqual(sent, []);
    await rebuild.click();
    await confirmRebuild.waitFor();
    await w.invoke('update', { id: ids[2], summary: '导入后的合成摘要' });
    await confirmRebuild.click();
    await p.getByText(/重建内容已变化/).waitFor();
    assert.deepEqual(sent, []);
    await rebuild.click();
    await button('确认重建向量').click();
    await plain('重建完成 · 已索引 7 · 待处理 0').waitFor();
    assert.equal(sent.length, 7);
    assert.equal(await rebuild.count(), 0);
    sent.length = 0;
    await button('立即备份').click();
    await p.getByText(/^备份已保存/).waitFor();
    const backupName = await backupSelect.inputValue();
    assert(backupName.startsWith('manual-'));
    assert.match(await backupSelect.locator('option:checked').innerText(), /（北京时间） · 手动 · /);
    await restore(backupName);
    await p.getByText(/^全库还有 7 条记忆待索引/).waitFor();
    await rebuild.click();
    await w.invoke('saveSettings', { autoIndex: true });
    await button('确认重建向量').click();
    await p.getByText(/向量设置或待索引数量已变化/).waitFor();
    assert.equal(await rebuild.count(), 0);
    await restore(backupName);
    assert.equal(await rebuild.count(), 0);
    await w.invoke('saveSettings', { autoIndex: false });
    const invoke = ui.invoke;
    try {
      ui.invoke = (panel, method, args) => {
        if (method === 'vectorStatus') throw Error('模拟状态读取失败');
        return invoke(panel, method, args);
      };
      await restore(backupName);
      await p.getByText(/暂时无法读取向量索引状态/).waitFor();
      assert.equal(await rebuild.count(), 0);
    } finally {
      ui.invoke = invoke;
    }
    assert.deepEqual(sent, []);
  } finally {
    await w.invoke('saveSettings', { embeddingEnabled: false });
    globalThis.fetch = originalFetch;
  }
  for (let i = 0; i < 20; i++) await w.invoke('create', { content: `跨页勾选样例 ${i}` });
  await tab('library');
  await button('列表').click();
  assert.equal(await titles.count(), 24);
  const bottom = p.locator('.sl-entry input').last();
  await bottom.focus();
  const scroll = await p.evaluate(() => scrollY);
  assert(scroll > 0);
  await bottom.press('Space');
  assert.equal(await p.evaluate(() => scrollY), scroll);
  await button('下一页').click();
  assert.equal(await titles.count(), 3);
  await allOnPage.click();
  assert.equal(await selectedRows.count(), 3);
  assert(await button('归档所选 (4)').isEnabled());
  await button('上一页').click();
  assert.equal(await selectedRows.count(), 1);
  assert(await bottom.isChecked());
  assert(await allOnPage.evaluate(el => el.indeterminate));
  console.log('PASS IME, stale results, selection across pages, transfer notice, consent and offline rebuild');
  await p.emulateMedia({colorScheme:'dark'});for(const id of ['library','owner','settings']){await tab(id);await check(id+' dark')}
  assert.deepEqual(errors,[]);console.log('PASS six panels; graph/list and fullscreen titlebar clearance; subject filters/default; owner edit and review; 360/1180 light/dark; key, permissions, autosave and import preview');
}finally{try{await b?.close()}finally{try{await w.stop()}finally{rmSync(dir,{force:true,recursive:true})}}}
