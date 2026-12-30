import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {Store} from '../src/store.js';
import {defaults} from '../src/config.js';
const db=new DatabaseSync(':memory:'),store=new Store(db,defaults);
for(let i=0;i<19;i++)store.run('create',{subject:i===0?'self':i<=5?'owner':'shared',kind:'experience',tier:['important','normal','precious'][i%3],title:`第${i+1}次在小镇的星空下漫步与观星`,content:`第${i+1}段模拟的星空记忆，不读取私人数据。`},true);
const rows=store.all();db.close();
const b=await chromium.launch({channel:'msedge',headless:true});try{
 const p=await b.newPage({offline:true,viewport:{width:1729,height:1059},reducedMotion:'no-preference'});p.setDefaultTimeout(6000);
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 const file=f=>readFileSync(new URL('../dist/webui.'+f,import.meta.url),'utf8');
 await p.setContent(`<style>body{font:14px/1.5 'Microsoft YaHei';margin:10px}*{box-sizing:border-box}${file('css')}</style><main></main>`);
 await p.evaluate(async({rows,src})=>{
  const bundle=(await import('data:text/javascript;charset=utf-8,'+encodeURIComponent(src))).default;
  const queue=new Map();let seq=0,t=0;
  window.requestAnimationFrame=cb=>{queue.set(++seq,cb);return seq};window.cancelAnimationFrame=id=>queue.delete(id);
  window.framesForTest=n=>{for(let i=0;i<n;i++){const batch=[...queue.values()];queue.clear();t+=50;for(const cb of batch)cb(t)}};
  await bundle.panels.library.mount({root:document.querySelector('main'),signal:new AbortController().signal,invoke:async method=>method==='list'?{rows,edges:[],localScope:'orbit-test'}:{displayName:'示例用户'}});
 },{rows,src:file('js')});
 await p.waitForFunction(()=>document.querySelector('.sl-graphbar button'),null,{polling:80});
 await p.evaluate(()=>[...document.querySelectorAll('button')].find(x=>x.textContent==='全屏').click());
 await p.waitForFunction(()=>document.querySelector('.sl-graph-overlay[open] .sl-node'),null,{polling:80});
 for(const mode of ['static','gentle','immersive']){
  await p.evaluate(mode => {
    const select = document.querySelector('.sl-graph-overlay[open] [aria-label="星图动效"]');
    select.value = mode;
    select.dispatchEvent(new Event('change'));
  }, mode);
  // Fullscreen visibility arrives asynchronously. The test drives animation frames manually.
  await p.waitForFunction(mode => {
    const graph = document.querySelector('.sl-graph-overlay[open] .sl-graph');
    return graph?.dataset.motionEffective === mode && graph.dataset.motionPaused === String(mode === 'static');
  }, mode, { polling: 40 });
  const result=await p.evaluate(mode=>{
   const nodes=[...document.querySelectorAll('.sl-stage .sl-node')];
   const memory=nodes.filter(n=>!n.classList.contains('sl-core'));
   const pos=()=>memory.map(n=>{const {e,f}=n.transform.baseVal.getItem(0).matrix;return [e,f]});
   const start=pos();let min=100,overlaps=0,spread=0;
   for(let i=0;i<(mode==='static'?1:40);i++){
    window.framesForTest(40);
    const captions=nodes.map(n=>n.querySelector('.sl-caption')).filter(x=>x&&getComputedStyle(x).visibility==='visible'&&+getComputedStyle(x).opacity>.1&&x.getBoundingClientRect().width);
    if(captions.length<14) throw Error('Missing orbit captions');
    const labels=captions.map(x=>x.getBoundingClientRect());
    min=Math.min(min,labels.length);
    for(let j=0;j<labels.length;j++)for(const y of labels.slice(j+1)){
     const x=labels[j];if(Math.min(x.right,y.right)-Math.max(x.left,y.left)>1&&Math.min(x.bottom,y.bottom)-Math.max(x.top,y.top)>1)overlaps++;
    }
    const coords=pos();spread=Math.max(spread,...coords.map(([x,y],j)=>Math.hypot(x-start[j][0],y-start[j][1])));
   }
   return {mode,count:memory.length,min,overlaps,spread};
  },mode);
  console.log(result);assert.equal(result.count,19);assert(result.min>=14);assert.equal(result.overlaps,0);assert(mode==='static'?result.spread<1:result.spread>100);
  if(mode==='gentle'&&process.env.ORBIT_PREVIEW)await p.screenshot({path:process.env.ORBIT_PREVIEW});
 }
 assert.deepEqual(errors,[]);
}finally{await b.close()}
