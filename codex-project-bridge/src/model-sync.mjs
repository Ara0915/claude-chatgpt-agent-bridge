import {readFile,writeFile,rename,unlink} from 'node:fs/promises';
import path from 'node:path';
import {homedir} from 'node:os';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
const day=86400000;
export async function atomicJson(file,value){
 const tmp=file+'.'+randomUUID()+'.tmp';await writeFile(tmp,JSON.stringify(value,null,2),{flag:'wx'});
 try{for(let attempt=0;;attempt++){try{await rename(tmp,file);break;}catch(e){if(attempt>=5||!['EPERM','EACCES','EBUSY'].includes(e.code))throw e;await new Promise(r=>setTimeout(r,50*(attempt+1)));}}}finally{await unlink(tmp).catch(()=>{});}
}
export function normalizeModels(items){
 const models=items.filter(m=>m.hidden!==true&&m.visibility!=='hide').map(m=>({id:m.model??m.slug??m.id,label:m.displayName??m.display_name??m.model??m.slug,reasoningEfforts:(m.supportedReasoningEfforts??m.supported_reasoning_levels??[]).map(r=>r.reasoningEffort??r.effort),available:true}));
 if(!models.length||models.some(m=>!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(m.id)||!m.reasoningEfforts.length||m.reasoningEfforts.some(e=>!['low','medium','high','xhigh','max','ultra'].includes(e))))throw new Error('Model discovery returned an empty or invalid list; previous catalog retained.');
 if(new Set(models.map(m=>m.id)).size!==models.length)throw new Error('Duplicate models in discovery response.');
 return models;
}
export async function queryModels(command){
 const child=spawn(command,['app-server','--stdio'],{windowsHide:true,stdio:['pipe','pipe','pipe']});
 const pending=new Map();let id=0,stopped=false;
 const lines=createInterface({input:child.stdout});
 const rejectAll=error=>{stopped=true;for(const p of pending.values())p.reject(error);pending.clear();};
 child.stderr.resume();child.on('error',rejectAll);child.on('exit',code=>rejectAll(new Error('Codex model-list process exited: '+code)));
 lines.on('line',line=>{let msg;try{msg=JSON.parse(line);}catch{return;}const p=pending.get(msg.id);if(p){pending.delete(msg.id);msg.error?p.reject(new Error(msg.error.message)):p.resolve(msg.result);}});
 const send=(method,params)=>new Promise((resolve,reject)=>{
  if(stopped){reject(new Error('Model-list process unavailable.'));return;}
  const key=++id;const timer=setTimeout(()=>{pending.delete(key);reject(new Error('Codex model discovery timed out.'));},10000);
  pending.set(key,{resolve:v=>{clearTimeout(timer);resolve(v);},reject:e=>{clearTimeout(timer);reject(e);}});
  child.stdin.write(JSON.stringify({id:key,method,params})+'\n');
 });
 child.stdin.on('error',rejectAll);
 try{
  await send('initialize',{clientInfo:{name:'codex-project-bridge-model-sync',version:'1.2.0'},capabilities:{experimentalApi:false}});
  child.stdin.write(JSON.stringify({method:'initialized',params:{}})+'\n');
  const models=[];let cursor=null;
  for(let page=0;page<20;page++){
   const result=await send('model/list',{includeHidden:false,limit:100,...(cursor?{cursor}:{})});models.push(...result.data);cursor=result.nextCursor;if(!cursor)return normalizeModels(models);
  }
  throw new Error('Model discovery pagination limit reached.');
 }finally{lines.close();child.stdin.end();child.kill();}
}
export async function syncModels(root,{force=false,command,query=queryModels,allowLiveDiscovery=false,cacheFile=path.join(homedir(),'.codex','models_cache.json'),catalogFile=new URL('./models.json',import.meta.url),now=Date.now()}={}){
 const statusFile=path.join(root,'model-sync-status.json');let previous={};
 try{previous=JSON.parse(await readFile(statusFile,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
 if(!force&&now-Date.parse(previous.lastAttemptAt)<day)return previous;
 const status={...previous,lastAttemptAt:new Date(now).toISOString(),intervalHours:24,state:'checking'};await atomicJson(statusFile,status);
 try{
  let models,source;
  delete status.liveDiscoveryError;
  try{if(!allowLiveDiscovery)throw new Error('Live account discovery disabled pending explicit approval for CLI state initialization.');models=await query(command);source='Codex app-server model/list';}catch(error){
   const cache=JSON.parse(await readFile(cacheFile,'utf8'));const fetched=Date.parse(cache.fetched_at);
   if(!Number.isFinite(fetched)||now-fetched>day||fetched>now+300000)throw new Error('Live discovery failed and cache is stale; previous catalog retained.');
   models=normalizeModels(cache.models);source='recent local Codex cache';status.liveDiscoveryError=error.message;
  }
  const current=JSON.parse(await readFile(catalogFile,'utf8'));
  const settings=JSON.parse(await readFile(path.join(root,'settings.json'),'utf8'));
  // Never silently change the selected model or claim a missing one is available.
  for(const old of current.models.filter(m=>m.id===settings.model||m.manualSelectionAllowed===true||m.id==='gpt-6.3-astra'))if(!models.some(m=>m.id===old.id))models.push({...old,available:old.manualSelectionAllowed===true?null:false,availability:old.manualSelectionAllowed===true?'unverified':'not-listed'});
  await atomicJson(catalogFile instanceof URL?await import('node:url').then(m=>m.fileURLToPath(catalogFile)):catalogFile,{schemaVersion:1,source,fetchedAt:new Date(now).toISOString(),models});
  Object.assign(status,{state:'updated',lastSuccessAt:new Date(now).toISOString(),source,modelCount:models.length});delete status.error;
 }catch(error){status.state='failed';status.error=error.message;}
 await atomicJson(statusFile,status);return status;
}
