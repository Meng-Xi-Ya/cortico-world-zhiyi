import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import definition from './src/index.js';
import { uiFingerprint } from './scripts/ui-fingerprint.mjs';

process.chdir(import.meta.dirname);
const app=process.env.COOPANION_APP || (()=>{throw Error('Set COOPANION_APP to the Coopanion resources/app directory')})();
const {build}=createRequire(join(app,'package.json'))('esbuild');
mkdirSync('dist',{recursive:true});
const contents=`
import {mountQuality} from './ui/quality.js';
import {mountLibrary,mountOwner} from './ui/library.js';
import {mountLogs,mountModel,mountSettings} from './ui/admin.js';
import './ui/admin.css';import './ui/library.css';import './ui/motion.css';
const mounts={library:mountLibrary,owner:mountOwner,quality:mountQuality,settings:mountSettings,model:mountModel,logs:mountLogs};
export default {panels:Object.fromEntries(Object.entries(mounts).map(([id,mount])=>[id,{
  async mount(ctx){
    const root=document.createElement('div');root.className='sy';root.dataset.panel=id;ctx.root.append(root);
    const controller=new AbortController(),abort=()=>controller.abort();
    ctx.signal?.addEventListener('abort',abort,{once:true});
    const call=(action,args={})=>ctx.invoke(action,[args]);
    const child=await mount({root,signal:controller.signal,call});
    return {dispose(){abort();child?.dispose?.();ctx.signal?.removeEventListener('abort',abort);root.remove()}};
  }
}]))};`;
const { metafile } = await build({
  stdin: { contents, resolveDir: process.cwd() }, bundle: true, format: 'esm', target: 'es2022',
  charset: 'utf8', outfile: 'dist/webui.js', legalComments: 'none', metafile: true,
});
const inputs = Object.keys(metafile.inputs).filter(path => path !== '<stdin>').sort();
const manifest = { inputs, digest: uiFingerprint(inputs) };
writeFileSync('scripts/ui-build.json', JSON.stringify(manifest, null, 2) + '\n');
const doc=definition.create({cfg:definition.defaults()}).webUi().promptDocs[0];
const prompts=[{key:doc.key,title:doc.title,role:doc.role,content:readFileSync(doc.path,'utf8')}];
writeFileSync('describe.json',JSON.stringify({...definition.describe,prompts},null,2)+'\n');
