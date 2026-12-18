import './upgrade.css';

export async function upgradeNotice(root,call,signal){
  let data;
  try{data=await call('upgradeNotice')}catch{return}
  if(!data||signal.aborted||!root.isConnected)return;
  const dialog=document.createElement('dialog');
  dialog.className='sy-upgrade';dialog.setAttribute('aria-label','织忆升级提醒');
  dialog.innerHTML=`<h2>织忆 0.2.1 更新</h2>
    <p>新增旧版记忆备份，追加导入可补齐关联。优化了主动查找往事的提示词。</p>
    <ul><li>主动检索新增可选的重排序，可对比排序前后的结果。服务不可用时沿用原顺序。</li>
    <li>模型设置分为向量检索和重排序两张卡片。更换模型或接口后，对应功能会自动关闭，等你确认后再开启。</li>
    <li>更新了记忆书写规范，引导 AI 用短标题概括主题，把详细经过写在正文里。</li></ul>
    <p role="alert" hidden></p><footer></footer>`;
  const footer=dialog.querySelector('footer'),error=dialog.querySelector('[role=alert]');
  let busy=false;
  async function dismiss(){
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
  }
  const b=document.createElement('button');b.type='button';b.textContent='我已知晓';b.onclick=dismiss;footer.append(b);
  dialog.oncancel=e=>{e.preventDefault();void dismiss()};
  signal.addEventListener('abort',()=>dialog.remove(),{once:true});
  root.append(dialog);dialog.showModal();
}
