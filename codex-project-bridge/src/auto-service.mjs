import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {writeFile} from 'node:fs/promises';
import {createBridge} from './server.mjs';
import {dispatchApproved,writeState} from './auto-dispatch.mjs';

export async function runAutoService(root,{create=createBridge,write=writeState,sleep=ms=>new Promise(r=>setTimeout(r,ms)),signal,log=console.log}={}){
 const {policy,submitTask,broker,server,refreshModels}=await create(root);
 let nextModelCheck=0;
 let lastHeartbeatWarning=0;
 try { while(!signal?.aborted){
  if(Date.now()>=nextModelCheck){await refreshModels().catch(error=>console.log('Model sync: '+error.message));nextModelCheck=Date.now()+60000;}
  let tasks=await broker.list({limit:200});
  const hasActiveTask=tasks.some(t=>['queued','running'].includes(t.status));
  const outcomes=hasActiveTask?[]:await dispatchApproved({policy,submitTask,limit:1});
  for(const outcome of outcomes)console.log(JSON.stringify(outcome));
  if(outcomes.length)tasks=await broker.list({limit:200});
  for(const task of tasks.filter(t=>['queued','running'].includes(t.status))){
   const file=path.join(policy.approvalDir(task.metadata.bridge_approval_id),'cancel-request.json');
   if(await policy.exists(file)){
    const request=await policy.json(file);
    if(request.task_id===task.id)await broker.cancel(task.id);
   }
  }
  try{await write(path.join(root,'auto-service-status.json'),{pid:process.pid,updatedAt:new Date().toISOString(),state:'running',activeTasks:tasks.filter(t=>['queued','running'].includes(t.status)).length});}
  catch(error){if(Date.now()-lastHeartbeatWarning>60000){log('Status heartbeat write failed; task queue continues. '+error.message);lastHeartbeatWarning=Date.now();}}
  await sleep(1000);
 }} finally {
  const tasks=await broker.list({limit:200});
  await Promise.allSettled(tasks.filter(t=>['queued','running'].includes(t.status)).map(t=>broker.cancel(t.id)));
  await server.close();
 }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const root=process.argv[2];
 if(!root||!path.isAbsolute(root))throw new Error('An absolute bridge control directory is required.');
 runAutoService(root).catch(async error=>{
  await writeFile(path.join(root,'auto-service-status.json'),JSON.stringify({state:'failed',error:error.message,updatedAt:new Date().toISOString()}));
  console.error(error);process.exitCode=1;
 });
}
