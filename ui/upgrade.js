import './upgrade.css';

export async function upgradeNotice(root,call,signal,pageId='world:zhiyi'){
  let data;
  try{data=await call('upgradeNotice')}catch{return}
  if(!data||signal.aborted||!root.isConnected)return;
  const dialog=document.createElement('dialog');
  dialog.className='sy-upgrade';dialog.setAttribute('aria-label','织忆升级提醒');
  dialog.innerHTML=`<small>织忆　/　0.1.x → 0.2.0</small>
    <h2>升级完成，旧版记忆已迁移</h2>
    <strong>0.2.0 有哪些变化？</strong>
    <ul><li>主动检索新增可选的重排序，可对比排序前后的结果。服务不可用时沿用原顺序。</li>
    <li>模型设置分为向量检索和重排序两张卡片。更换模型或接口后，对应功能会自动关闭，等你确认后再开启。</li>
    <li>更新了记忆书写规范，引导 AI 用短标题概括主题，把详细经过写在正文里。</li></ul>
    <strong>为什么要迁移？</strong>
    <p>为让内部标识与「织忆」的名称一致，本版将旧标识 shiyi-public 改为 zhiyi。记忆库按标识分目录存放，直接切换会打开一个空库。因此，织忆已在本机把旧库复制到新目录。</p>
    <p>以下是迁移时的统计。旧库保留不变，之后的新增和修改只写入新版。</p>
    <dl></dl>
    <strong>请重新授权并配置模型</strong>
    <p>权限、模型配置和接口密钥绑定旧标识，未随记忆库一起迁移。</p>
    <ul><li>系统设置：按需开启读写、管理、定时整理、自主回忆和记忆注入。</li>
    <li>模型设置：重新配置向量检索和密钥，也可选用新增的重排序。</li></ul>
    <p role="alert" hidden></p><footer></footer>`;
  for(const [title,value] of [['长期记忆',data.memories],['记忆关联',data.edges],['历史修订',data.revisions],['主人档案',data.owner]]){
    const cell=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');
    dt.textContent=title;dd.textContent=String(value);cell.append(dt,dd);dialog.querySelector('dl').append(cell);
  }
  const footer=dialog.querySelector('footer'),error=dialog.querySelector('[role=alert]');
  let busy=false;
  async function dismiss(target){
    if(busy)return;
    busy=true;error.hidden=true;
    for(const b of footer.children)b.disabled=true;
    try{
      if(!await call('ackUpgrade',{key:data.key}))throw Error();
    }catch{
      busy=false;for(const b of footer.children)b.disabled=false;
      error.hidden=false;error.textContent='未能保存确认状态，请重试。';return;
    }
    if(signal.aborted)return;
    dialog.close();dialog.remove();
    if(target)location.hash='#/provider/'+encodeURIComponent(pageId)+'/'+target;
  }
  for(const [label,target] of [['稍后设置',''],['前往模型设置','model'],['前往系统设置','settings']]){
    const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=()=>dismiss(target);footer.append(b);
  }
  dialog.oncancel=e=>{e.preventDefault();void dismiss('')};
  signal.addEventListener('abort',()=>dialog.remove(),{once:true});
  root.append(dialog);dialog.showModal();
}
