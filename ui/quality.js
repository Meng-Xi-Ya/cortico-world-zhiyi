// Memory text and metadata are always rendered as text, including in the full preview.
const el = (tag,cls='',text) => {
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text!=null)node.textContent=String(text);
  return node;
};
const wrap=(cls,...children)=>{const n=el('div',cls);n.append(...children);return n};
const hint=text=>el('p','sy-hint',text);
const subject={self:'自己',owner:'主人',shared:'共同经历'};
const tiers={normal:'普通',important:'重要',precious:'珍贵'};
const status={active:'活跃',fuzzy:'模糊',faded:'淡出',expired:'已到期',candidate:'待确认',conflict:'有冲突',archived:'已归档',superseded:'已替代'};
const kinds={profile:'个人资料',preference:'喜好习惯',experience:'经历',relationship:'人际关系',emotion:'情绪感受',commitment:'待办约定',self:'自我经历'};
const protections={locked:'锁定',pinned:'置顶',sensitive:'敏感',localOnly:'仅本地',suppressed:'禁止自动召回'};
const relation={related:'关联',cause:'导致',next:'后续',conflict:'矛盾',supports:'印证',supersedes:'替代'};
const groups=[
  ['duplicates','疑似重复','相似不是重复。只有同主体、同类型的有效条目才可归并。'],
  ['conflicts','矛盾与待核实','明确标记与本地猜测分开显示；时间变化、不同场景都可能解释差异。'],
  ['attribution','主体归属','可能有说话人或归属混淆，请结合证据核对。不会自动更改归属。'],
  ['sources','来源与证据','缺少标注或证据摘录不等于信息失实；可在记忆库补充。']
];
const time=ts=>ts?new Date(ts).toLocaleString('zh-CN',{hour12:false,timeZone:'Asia/Shanghai'}):'未标注';
const anchors=m=>[m.id,subject[m.subject],kinds[m.kind],tiers[m.tier],status[m.status]].filter(Boolean).join(' · ');
const name=m=>m.title||m.id;

function record(m,label){
  const plain=(title,value)=>{
    const p=el('p','',value||'未填写');p.style.whiteSpace='pre-wrap';
    return wrap('sa-row',el('strong','',title),p);
  };
  const flags=Object.entries(protections).filter(([key])=>m[key]).map(([,label])=>label);
  return wrap('sa-list',el('strong','',`${label} · ${name(m)}`),hint(anchors(m)),
    hint(`发生 ${time(m.occurredAt)}${m.expiresAt?' · 到期 '+time(m.expiresAt):''} · 可信度 ${Math.round(m.confidence*100)}%`),
    hint(`保护：${flags.join('、')||'无'}${m.kind==='commitment'?' · '+(m.done?'已完成':'未完成'):''}`),
    hint(`标签：${m.tags?.join('、')||'无'}`),plain('正文',m.content),plain('摘要',m.summary),
    plain('来源',m.source),plain('来源渠道',m.provider),plain('证据摘录',m.evidence),plain('最近一次确认依据',m.lastEvidence));
}

export function mountQuality(ctx){
  const page=el('section','sa-page'),head=el('header','sa-head'),feedback=el('div','sa-status');
  const overview=el('dl','sa-stats'),coverage=hint(''),history=el('div','sa-list');
  const sections=new Map();
  let dead=false,busy=false,historyOffset=0;
  const inactive=()=>dead||ctx.signal?.aborted;
  feedback.setAttribute('role','status');feedback.hidden=true;
  function tell(text='',error=false){if(!inactive()){feedback.hidden=!text;feedback.textContent=text;feedback.dataset.error=String(error)}}
  function button(label,fn,primary=false){
    const b=el('button','sy-btn'+(primary?' sy-primary':''),label);b.type='button';b.onclick=fn;return b;
  }
  async function task(fn){
    if(busy||inactive())return;
    busy=true;page.setAttribute('aria-busy','true');tell('正在处理…');
    try{const message=await fn();tell(message)}catch(e){tell(e?.message||'操作未完成，请刷新重试。',true)}
    finally{busy=false;page.removeAttribute('aria-busy')}
  }
  function card(title,description,list){
    const heading=el('h3','',title);
    const box=el('section','sy-card');box.append(wrap('sa-title',heading),wrap('sa-body',hint(description),list));page.append(box);
    return heading;
  }
  const refresh=button('刷新检查',()=>void task(async()=>{
    await load(0);
    return '本地检查已更新。';
  }),true);
  head.append(wrap('',el('h2','','记忆质量'),hint('本地规则只提供线索，不调用模型或外部服务，不自动删改。')),refresh);
  page.append(head,feedback,overview,coverage);
  for(const [key,label,note] of groups){const list=el('div','sa-list'),title=card(label,note,list);sections.set(key,{list,title,label})}
  card('归并记录与撤销','可撤销本库中仍匹配的归并。备份包含记忆、原有关系和版本，不包含本面板的撤销流水。',history);
  ctx.root.append(page);

  function drawFinding(group,item){
    const d=el('details','sa-row'),panel=el('div','sa-body');
    const caption=item.rows.map(name).join(' ↔ ');
    d.append(el('summary','',`${item.score?item.score+'% · ':''}${caption}`),hint(group==='conflicts'?(item.explicit?'已有标记 · ':'疑似 · ')+item.reason:item.reason));
    if(item.expected)d.append(hint(`当前：${subject[item.rows[0].subject]} · 建议核对：${subject[item.expected]}`));
    for(const m of item.rows)d.append(hint(`${anchors(m)} · 来源：${m.source||'未标注'}`));
    if(item.blocked)d.append(hint(item.blocked));
    let controls;
    function reset(){panel.replaceChildren();controls.hidden=false;controls.firstElementChild.focus()}
    const inspect=button('查看正文和来源',()=>void task(async()=>{
      const docs=await Promise.all(item.rows.map(m=>ctx.call('qualityInspect',{id:m.id})));
      if(inactive())return;
      panel.replaceChildren(wrap(docs.length>1?'sa-grid':'sa-body',...docs.map((m,i)=>record(m,`条目 ${i+1}`))),
        wrap('sa-bar',button('收起正文',reset),...mergeButtons()));
      controls.hidden=true;panel.querySelector('button').focus();
    }));
    const mergeButtons=()=>group==='duplicates'&&!item.blocked?[button('预览归并',()=>void task(()=>openPreview(item.rows[0].id,item.rows[1].id)),true)]:[];
    controls=wrap('sa-bar',inspect,...mergeButtons());
    d.append(controls,panel);return d;

    async function openPreview(keepId,duplicateId){
      const p=await ctx.call('qualityPreview',{keepId,duplicateId});if(inactive())return;
      const match=el('p','sa-note',`相似度 ${p.score}%（启发式）。不拼接或改写正文；主条目不变，重复条目将标为「已替代」，可在归并记录中撤销。请先核对两条记忆的全部内容。`);
      const edges=el('details','sa-row');edges.append(el('summary','',`保留 ${p.edgeCount} 条原有关联，新增 1 条替代关系`));
      edges.append(hint(`新增：${p.adds.from} → ${p.adds.to}（替代）`));
      for(const e of p.edges)edges.append(hint(`${e.from} → ${e.to}（${relation[e.type]??e.type}）`));
      if(p.edgeCount>p.edges.length)edges.append(hint(`仅预览前 ${p.edges.length} 条；其余原关系同样保留。`));
      const cancel=button('取消归并',reset);
      const swap=button('交换主条目',()=>void task(()=>openPreview(duplicateId,keepId)));
      const confirm=button('确认归并',()=>void task(async()=>{
        await ctx.call('qualityMerge',{token:p.token,confirm:true});
        if(inactive())return;
        panel.replaceChildren(hint('已归并；可在归并记录中撤销。'));
        try{await load(0)}catch{throw Error('已归并，但列表未能更新。请刷新查看归并记录。')}
        return '已归并：原正文与原有关系均保留。';
      }),true);
      controls.hidden=true;panel.replaceChildren(match,wrap('sa-grid',record(p.keep,'保留为主条目'),record(p.duplicate,'退为历史的原条目')),
        edges,wrap('sa-bar',cancel,swap,confirm));cancel.focus();
    }
  }
  function renderReport(r){
    const stat=(key,value)=>{const d=wrap('sa-stat',el('dt','',key),el('dd','',value));return d};
    overview.replaceChildren(stat('已检查',r.scanned),...groups.map(([key,label])=>stat(label,r.totals[key])));
    coverage.textContent=`全文一致性、主体、来源和现有冲突检查 ${r.scanned} 条未归档且未被替代的记忆；近似文本比较最近 ${r.nearScanned} 条，结果可能有漏报。`;
    for(const [key,section] of sections){
      const items=r[key],count=r.totals[key];section.title.textContent=`${section.label} · ${count}`;
      section.list.replaceChildren(...items.map(item=>drawFinding(key,item)));
      if(!count)section.list.append(hint('本次检查未发现这类线索。'));
      else if(count>items.length)section.list.append(hint(`展示前 ${items.length} 条。`));
    }
  }
  function drawHistory(data,offset){
    historyOffset=offset;history.replaceChildren();
    if(!data.items.length)history.append(hint('暂无归并记录。'));
    for(const row of data.items){
      const line=wrap('sa-row',el('strong','',`${name(row.keep)} ← ${name(row.duplicate)}`),
        hint(`${time(row.mergedAt)} · ${row.keep.id} ← ${row.duplicate.id}`));
      if(row.restoredAt)line.append(hint(`已撤销 · ${time(row.restoredAt)}`));
      else if(row.blocked)line.append(hint(row.blocked));
      else{
        const begin=button('撤销归并',()=>{begin.hidden=true;ask.hidden=false;cancel.focus()});
        const cancel=button('取消',()=>{ask.hidden=true;begin.hidden=false;begin.focus()});
        const yes=button('确认撤销归并',()=>void task(async()=>{
          await ctx.call('qualityRestore',{id:row.id,confirm:true});
          if(inactive())return;
          ask.replaceChildren(hint('归并已撤销。'));
          try{await load(historyOffset)}catch{throw Error('已撤销，但列表未能更新。请刷新查看。')}
          return '归并已撤销，原条目已退出替代状态。';
        }),true);
        const ask=wrap('sa-confirm',el('span','','撤销将恢复原条目，并移除本次新增的替代关系（如仍存在）；不修改主条目。'),cancel,yes);ask.hidden=true;
        line.append(wrap('sa-bar',begin,ask));
      }
      history.append(line);
    }
    if(offset||data.next!==null)history.append(wrap('sa-bar',
      ...(offset?[button('上一页归并记录',()=>void task(()=>loadHistory(Math.max(0,offset-25))))]:[]),
      ...(data.next!==null?[button('下一页归并记录',()=>void task(()=>loadHistory(data.next)))]:[])));
  }
  async function loadHistory(offset){const data=await ctx.call('qualityHistory',{offset});if(!inactive())drawHistory(data,offset)}
  async function load(offset){
    const [r,log]=await Promise.all([ctx.call('qualityScan',{}),ctx.call('qualityHistory',{offset})]);
    if(!inactive()){renderReport(r);drawHistory(log,offset)}
  }
  function dispose(){if(dead)return;dead=true;ctx.signal?.removeEventListener('abort',dispose);page.remove()}
  ctx.signal?.addEventListener('abort',dispose,{once:true});
  if(ctx.signal?.aborted)dispose();else void task(()=>load(0));
  return {dispose};
}
