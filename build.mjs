import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import definition from './src/index.js';

process.chdir(import.meta.dirname);
const app=process.env.COOPANION_APP || (()=>{throw Error('Set COOPANION_APP to the Coopanion resources/app directory')})();
const {build}=createRequire(join(app,'package.json'))('esbuild');
mkdirSync('dist',{recursive:true});
const contents=`
import {mountQuality} from './ui/quality.js';
import {upgradeNotice} from './ui/upgrade.js';
import {mountLibrary,mountOwner} from './ui/library.js';
import {mountLogs,mountJobs,mountModel,mountSettings} from './ui/admin.js';
import './ui/admin.css';import './ui/library.css';import './ui/motion.css';
const mounts={library:mountLibrary,owner:mountOwner,quality:mountQuality,logs:mountLogs,jobs:mountJobs,model:mountModel,settings:mountSettings};
export default {panels:Object.fromEntries(Object.entries(mounts).map(([id,mount])=>[id,{
  async mount(ctx){
    const root=document.createElement('div');root.className='sy';root.dataset.panel=id;ctx.root.append(root);
    const controller=new AbortController(),abort=()=>controller.abort();
    ctx.signal?.addEventListener('abort',abort,{once:true});
    const call=(action,args={})=>ctx.invoke(action,[args]);
    const child=await mount({root,signal:controller.signal,call});
    void upgradeNotice(root,call,controller.signal,ctx.pageId);
    return {dispose(){abort();child?.dispose?.();ctx.signal?.removeEventListener('abort',abort);root.remove()}};
  }
}]))};`;
await build({stdin:{contents,resolveDir:process.cwd()},bundle:true,format:'esm',target:'es2022',charset:'utf8',outfile:'dist/webui.js',legalComments:'none'});
const doc=definition.create({cfg:definition.defaults()}).webUi().promptDocs[0];
const prompts=[{key:doc.key,title:doc.title,role:doc.role,content:readFileSync(doc.path,'utf8')}];
writeFileSync('describe.json',JSON.stringify({...definition.describe,prompts},null,2)+'\n');
