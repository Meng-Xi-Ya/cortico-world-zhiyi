import assert from 'node:assert/strict';
import {graphHighlight,graphLayout,graphTimeMarks,ownerOverview,parseGraphLayout,rasterInfo,readAvatar,rowsAt} from '../ui/library.js';
import {orbitPoint} from '../ui/motion.js';
import { graphPreview } from '../ui/graph-layout.js';

{
  const stars = [4, -4, 2, 3, 5, 6, 45, 46].map(x => ({ x, y: 0, radius: 5, m: {}, target: { x } }));
  const core = { x: 0, y: 0, radius: 10, target: { core: 'self' } };
  const matrix = { a: 2, b: 0, c: 0, d: 2, e: 101, f: 43 };
  const cursor = { x: 101, y: 43 };
  const preview = (nodes, ranked, at, focus) => graphPreview(nodes, ranked, n => n, matrix, at, focus);
  const hit = preview([...stars, core], stars, cursor);
  assert.equal(hit.nearest, core.target);
  assert.deepEqual(hit.near.map(n => n.x), [2, 3, 4, -4, 5]);
  assert.deepEqual(preview(stars.slice(6), stars, cursor).near, [stars[6]]);
  assert.deepEqual(preview(stars, stars, { x: NaN, y: 43 }), { nearest: null, near: [] });
  assert.equal(preview([core], [], { ...cursor, x: 122 }).nearest, null);
  assert.deepEqual(preview(stars, stars, null, { star: stars[7] }), { nearest: null, near: [stars[7]] });
}

const id=i=>'M'+i.toString(16).padStart(16,'0');
const row=(i,options={})=>({id:id(i),title:`记忆 ${i}`,content:`正文 ${i}`,summary:`摘要 ${i}`,tags:[],kind:'experience',subject:'self',tier:'normal',status:'active',occurredAt:i*1000,updatedAt:i*1000,strength:1,...options});
const fixture=[row(1),row(2,{subject:'owner'}),row(3,{subject:'shared',tier:'precious'}),row(4,{subject:'owner',sensitive:true}),row(5,{subject:'shared',localOnly:true}),row(6,{subject:'owner',suppressed:true}),row(7,{subject:'owner',status:'archived'}),row(8,{subject:'shared',status:'conflict'}),row(9,{subject:'owner',status:'candidate'}),row(10,{subject:'shared',kind:'preference'})];
const edge=(from,to,type='related')=>({from:id(from),to:id(to),type});
const edges=[edge(1,3),edge(3,2,'next'),edge(2,4),edge(3,1000)];

const model=graphLayout(fixture,edges);
assert.deepEqual(model.cores.map(({key})=>key),['self','owner']);
assert.equal(model.connections.length,3,'ignore unmatched endpoints');
assert.deepEqual(graphLayout(fixture,edges),model,'layout is deterministic');
const unlinked = graphLayout(fixture, []);
for(const core of unlinked.cores)for(const n of unlinked.nodes.filter(n=>n.key===core.key)){
  assert(Math.abs(Math.hypot(n.x-core.x,n.y-core.y)-105)<.01,'personal memories circle their own core');
}
assert.equal(model.nodes.filter(n=>n.orbit.cluster).length,4);
assert.equal(new Set(model.nodes.filter(n=>n.orbit.cluster).map(n=>n.orbit.cluster)).size,1);
for(const e of model.connections){
  for(const t of [0,10000,60000,120000]){
    const [x,y]=orbitPoint(e.a.orbit,t),[u,v]=orbitPoint(e.b.orbit,t);
    assert(Math.abs(Math.hypot(x-u,y-v)-Math.hypot(e.a.x-e.b.x,e.a.y-e.b.y))<1e-6);
  }
}
const galaxyRows=[row(1),...Array.from({length:5},(_,i)=>row(i+2,{subject:'owner'})),
  ...Array.from({length:13},(_,i)=>row(i+7,{subject:'shared'}))];
const galaxy=graphLayout(galaxyRows,[]);
const shared=galaxy.nodes.filter(n=>n.key==='shared');
assert.equal(new Set(shared.map(n=>n.orbit.track)).size,2,'a dozen shared memories are staggered over two tracks');
assert(Math.min(...shared.map(n=>n.x))<120&&Math.max(...shared.map(n=>n.x))>840,'shared memories span the outer canvas');
assert(Math.min(...shared.map(n=>n.y))<85&&Math.max(...shared.map(n=>n.y))>455,'shared memories fill upper and lower arcs');
for(const n of shared){
  const {cx,cy,rx,ry,period}=n.orbit.track;
  assert(Math.abs(((n.x-cx)/rx)**2+((n.y-cy)/ry)**2-1)<.00001);
  for(const c of galaxy.cores)assert(((c.x-cx)/rx)**2+((c.y-cy)/ry)**2<1,'shared orbit encloses both cores');
  const speed=t=>{const [x,y]=orbitPoint(n.orbit,t),[xx,yy]=orbitPoint(n.orbit,t+250);return Math.hypot(xx-x,yy-y)};
  const steps=Array.from({length:20},(_,i)=>speed(i*period/20));
  assert(Math.max(...steps)/Math.min(...steps)<1.04,'shared elliptic track is traversed at uniform speed');
}
assert.deepEqual([...graphHighlight(model.nodes,model.connections,{id:id(3)}).ids].sort(),[id(1),id(2),id(3)]);
assert.deepEqual([...graphHighlight(model.nodes,model.connections,{core:'self'}).ids].sort(),[1,3,5,8,10].map(id));
assert.equal(graphLayout(fixture,edges,{connected:true}).nodes.length,4);
const moved=graphLayout(fixture,edges,{points:new Map([[id(3),[777,51]]]),focus:id(3)}).index.get(id(3));
assert.deepEqual([moved.x,moved.y,moved.fixed],[777,51,true],'focus must not overwrite dragged coordinates');
const many=Array.from({length:250},(_,i)=>row(i+1));
const dense=many.slice(0,45).flatMap((a,i)=>many.slice(i+1,45).map(b=>({from:a.id,to:b.id,type:'related'})));
const bounded=graphLayout(many,dense,{focus:id(250)});
assert.equal(bounded.poolSize,250);assert.equal(bounded.nodes.length,200);assert.equal(bounded.connections.length,900);
assert(bounded.index.has(id(250)),'focused node survives display limits');
assert(bounded.nodes.every(n=>Number.isFinite(n.x)&&Number.isFinite(n.y)));

const invalid=JSON.stringify({viewport:{scale:900,x:'42',y:-100000},points:[[id(1),[120,-100]],[id(2),['2',32]],['__proto__',[200,200]],[id(4),[2,43,65]]]});
assert.deepEqual(parseGraphLayout(invalid),{scale:5,x:0,y:-2700,points:new Map([[id(1),[120,28]]])});
assert.deepEqual(parseGraphLayout('dangerously invalid'),{scale:1,x:0,y:0,points:new Map()});
const dates=[row(3),row(1),row(2,{occurredAt:0}),row(4,{occurredAt:3000}),row(5,{occurredAt:'2000'})];
assert.deepEqual(graphTimeMarks(dates),[1000,3000]);assert.strictEqual(rowsAt(dates,null),dates);
assert.deepEqual(rowsAt(dates,2999).map(m=>m.id),[id(1)]);assert.deepEqual(rowsAt(dates,3000).map(m=>m.id),[id(3),id(1),id(4)]);
const stats=ownerOverview(fixture);assert.deepEqual({...stats,recent:stats.recent.map(m=>m.id)}, {owner:4,shared:4,precious:1,recent:[id(3),id(2)]});

const pngHeader=(w,h)=>{
  const bytes=new Uint8Array(33);bytes.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82]);
  const view=new DataView(bytes.buffer);view.setUint32(16,w);view.setUint32(20,h);return bytes;
};
assert.deepEqual(rasterInfo(pngHeader(128,128)),{mime:'image/png',width:128,height:128});
assert.deepEqual(rasterInfo(new Uint8Array([255,216,255,224,0,2,255,192,0,8,8,0,7,0,9,3])),{mime:'image/jpeg',width:9,height:7});
assert.equal(rasterInfo(new Uint8Array([255,216,255,192,0,10,8])),null);
assert.equal(rasterInfo(Buffer.from('<svg onload="alert(1)" />')),null);
const avatar=(w,h)=>'data:image/png;base64,'+Buffer.from(pngHeader(w,h)).toString('base64');
for(const value of ['javascript:alert(1)','https://example.com/avatar','data:image/svg+xml,<svg />',avatar(8192,128),avatar(128,128)+'\n']){
  assert.equal(readAvatar({read:()=>value},'owner'),'');
}
assert.equal(readAvatar({read:()=>avatar(128,128)},'self'),avatar(128,128));
console.log('PASS deterministic multi-track galaxy, constant orbit speed, graph limits, neighborhoods, safe layout parsing, dates, owner activity and raster URL validation');

// Optional browser test mounts the unbundled UI with synthetic records; no build or backend is needed.
if(process.argv.includes('--browser')){
  const { loadSourcePage } = await import('./source-page.mjs');
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try{
    const p=await browser.newPage({viewport:{width:1180,height:850},reducedMotion:'reduce'});p.setDefaultTimeout(5000);
    const errors=[],unexpected=[];p.on('pageerror',error=>errors.push(error.message));
    let scope='c2d9f892-ea01-451d-a5ef-1f9bcfc85445',profile={displayName:'测试主人'},records=fixture.slice(0,5);const writes=[];
    await p.exposeFunction('rpc',(action,args)=>{
      if(action==='list')return {rows:records,edges,localScope:scope};
      if(action==='ownerRead')return profile;
      if(action==='ownerSuggestions')return [];
      if(action==='ownerSave'){writes.push(args.patch);profile={...profile,...args.patch};return profile}
      throw Error(`Unexpected RPC: ${action}`);
    });
    await loadSourcePage(p, ['library.js', 'motion.js', 'library.css', 'admin.css', 'motion.css'],
      `<!doctype html><meta charset=utf-8><link rel=icon href="data:,">
       <link rel=stylesheet href=/admin.css><link rel=stylesheet href=/library.css>
       <link rel=stylesheet href=/motion.css><main class=sy></main>`, unexpected);
    await p.evaluate(async()=>{
      const ui=await import('/library.js');let ctl;
      window.mount=(mode='graph')=>{ctl?.abort();ctl=new AbortController();
        ui[mode==='graph'?'mountLibrary':'mountOwner']({root:document.querySelector('main'),signal:ctl.signal,call:window.rpc});};
    });
    const mount=async mode=>{await p.evaluate(value=>window.mount(value),mode);await (mode==='owner'?p.getByRole('button',{name:'编辑档案'}):p.locator('.sl-core').first()).waitFor()};
    const button=name=>p.getByRole('button',{name,exact:true});
    const node=i=>button(`记忆 ${i}`);
    const transform=locator=>locator.getAttribute('transform');
    await mount('graph');assert.equal(await p.locator('.sl-core').count(),2);
    await node(3).hover();
    assert.equal(await p.locator('.sl-node.sl-wash, .sl-node.sl-lit').count(), 0);
    assert.equal(await node(5).evaluate(n=>getComputedStyle(n).opacity), '1');
    assert.equal(await p.locator('.sl-belongs').count(), 2);
    await node(1).locator('circle').last().hover();
    assert.equal(await p.locator('.sl-belongs').count(), 3);
    await node(5).locator('circle').last().hover();
    assert.equal(await p.locator('.sl-belongs').count(), 4);
    await p.mouse.move(0, 0);
    assert.equal(await p.locator('.sl-belongs').count(), 2);
    assert.equal(await p.locator('.sl-edge').count(), 3);
    assert.equal(await p.locator('.sl-edge-next[marker-end]').count(), 1);
    const range = p.getByRole('slider', { name: '按发生时间回看' });
    const panel = p.locator('main');
    await panel.evaluate(el => {
      el.style.cssText = 'height:610px;overflow:auto';
      el.scrollTop = el.scrollHeight;
    });
    const top = () => panel.evaluate(el => el.scrollTop);
    const before = await top();
    assert(before > 0);
    const track = await range.boundingBox();
    await p.mouse.click(track.x + track.width * 0.5, track.y + track.height / 2);
    assert.equal(await p.locator('.sl-belongs').count(), 2, 'precious shared membership survives time changes');
    assert.equal(await top(), before, 'timeline keeps panel scroll');
    assert.equal((await range.boundingBox()).width, track.width);
    await panel.evaluate(el => { el.scrollTop = 50; });
    await button('重置').click();
    assert.equal(await top(), 50, 'reset keeps panel scroll');
    await panel.evaluate(el => el.removeAttribute('style'));
    await range.focus();await p.keyboard.press('Home');
    await node(2).waitFor({state:'detached'});assert.equal(await node(1).count(),1);
    await button('回到全部时间').click();await node(2).waitFor();
    const initial=await transform(node(1));
    const point=await node(1).locator('circle').last().boundingBox();assert(point);
    await p.mouse.move(point.x+point.width/2,point.y+point.height/2);await p.mouse.down();await p.mouse.move(point.x+point.width/2+38,point.y+point.height/2+28,{steps:5});await p.mouse.up();
    await p.getByText('节点位置已保存在此设备。').waitFor();const saved=await transform(node(1));assert.notEqual(saved,initial);
    await mount('graph');assert.equal(await transform(node(1)),saved);
    const originalScope=scope;scope='be4d634c-482a-47f4-a04b-d633213fffe3';await mount('graph');assert.equal(await transform(node(1)),initial);
    scope=originalScope;await mount('graph');assert.equal(await transform(node(1)),saved);
    p.once('dialog',dialog=>dialog.accept());await button('重置').click();assert.equal(await transform(node(1)),initial);
    const recent = p.locator('.sl-library > section:last-child');
    await recent.getByText('最近经历', { exact: true }).waitFor();
    assert.equal(await recent.locator('.sl-owner-numbers').count(), 0);
    assert.equal(await recent.locator('.sl-owner-recent button').count(), 0);
    assert.equal(await recent.locator('button.sl-owner-recent > strong').count(), 2);
    await mount('owner');
    await p.getByText('从记忆补充档案', { exact: true }).waitFor();
    assert.deepEqual(await p.locator('.sl-owner > .sl-owner-card').evaluateAll(cards =>
      cards.map(card => card.querySelector('h3')?.textContent)), ['档案内容', '待审核建议', '从记忆补充档案']);
    assert.equal(await p.getByText('最近经历', { exact: true }).count(), 0);
    const png=await p.evaluate(()=>{const canvas=document.createElement('canvas');canvas.width=32;canvas.height=32;return canvas.toDataURL().split(',')[1]});
    const upload=p.getByLabel('选择本地头像');
    await upload.setInputFiles({name:'bad.svg',mimeType:'image/svg+xml',buffer:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" />')});
    await p.getByText(/仅接受尺寸合适/).waitFor();
    await upload.setInputFiles({name:'local.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
    await p.getByText('已保存本地头像。').waitFor();assert.equal(writes.length,0);
    await mount('graph');assert.equal(await p.locator('.sl-core-owner image').count(),1);
    scope='be4d634c-482a-47f4-a04b-d633213fffe3';await mount('graph');assert.equal(await p.locator('.sl-core-owner image').count(),0);
    scope=originalScope;await mount('owner');await button('移除本地头像').click();await p.getByText('已移除本地头像。').waitFor();
    const source=p.getByLabel('选择一条记忆',{exact:true});assert.deepEqual(await source.locator('option').evaluateAll(items=>items.map(i=>i.value)),['',id(3),id(2)]);
    await source.selectOption(id(3));await button('使用所选记忆').click();await p.getByLabel('将保存的完整内容').fill('已人工核对');
    await button('预览并确认').click();assert.equal(writes.length,0);await button('确认补充并保存').click();
    await p.getByText('已确认并补充档案').waitFor();assert.deepEqual(writes,[{notes:'已人工核对'}]);

    records=[];await mount('graph');await p.getByText('从第一颗星开始').waitFor();assert.equal(await p.locator('.sl-core').count(),2);
    await p.setViewportSize({width:360,height:850});assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
    console.log('PASS graph UI hover/timeline/drag/reset, cross-scope isolation, local-only avatar, explicit owner confirmation, empty guidance');
  }finally{await browser.close()}
}
