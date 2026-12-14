import {readdir,readFile,writeFile,rename,unlink} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
const uuid=/^[0-9a-f-]{36}$/i;
export async function writeState(file,value,{renameFile=rename,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 const temporary=file+'.'+randomUUID()+'.tmp';
 await writeFile(temporary,JSON.stringify(value,null,2),{flag:'wx'});
 try{
  for(let attempt=0;;attempt++){
   try{await renameFile(temporary,file);break;}
   catch(error){if(attempt>=5||!['EPERM','EACCES','EBUSY'].includes(error.code))throw error;await sleep(50*(attempt+1));}
  }
 }finally{await unlink(temporary).catch(()=>{});}
}

export async function storedTasks(root){
 const records=[];
 let sessions=[];
 try{sessions=await readdir(path.join(root,'sessions'),{withFileTypes:true});}catch(e){if(e.code!=='ENOENT')throw e;}
 for(const session of sessions.filter(e=>e.isDirectory()&&!e.isSymbolicLink())){
  try{records.push(...JSON.parse(await readFile(path.join(root,'sessions',session.name,'tasks.json'),'utf8')).tasks);}catch(e){if(e.code!=='ENOENT'&&!(e instanceof SyntaxError))throw e;}
 }
 return records;
}

// The GUI creates grants. This function only consumes explicitly auto-marked grants.
export async function dispatchApproved({policy,submitTask,limit=Infinity}){
 let directories=[];
 try{directories=await readdir(path.join(policy.root,'approvals'),{withFileTypes:true});}catch(e){if(e.code!=='ENOENT')throw e;}
 const pending=[];
 for(const dir of directories.filter(e=>e.isDirectory()&&uuid.test(e.name))){
  const folder=policy.approvalDir(dir.name);
  if(await policy.exists(path.join(folder,'consumed.json'))||await policy.exists(path.join(folder,'revoked')))continue;
  try{
   const grant=await policy.json(path.join(folder,'grant.json'));
   if(grant.autoSubmit!==true)continue;
   if(await policy.exists(path.join(folder,'dispatch.json')))continue;
   pending.push({id:dir.name,folder,request:await policy.json(path.join(folder,'request.json')),approvedAt:grant.approvedAt});
  }catch(e){if(e.code!=='ENOENT')throw e;}
 }
 pending.sort((a,b)=>a.approvedAt.localeCompare(b.approvedAt)||a.id.localeCompare(b.id));
 const outcomes=[];
 let submittedCount=0;
 for(const {id,folder,request:r} of pending){
  if(submittedCount>=limit)break;
  let state;
  try{
   const task=await submitTask({task:r.task,workspace:r.workspace,context:r.context,success_criteria:r.successCriteria,target_agent:r.targetAgent??'codex',mode:'workspace_write',approval_id:id},{autoSubmission:true});
   state={state:'submitted',task_id:task.id,submittedAt:new Date().toISOString()};
   submittedCount++;
  }catch(e){state={state:'failed',error:e.message,failedAt:new Date().toISOString()};}
  // A competing legacy submission may already have reserved it. Never retry it.
  await writeState(path.join(folder,'dispatch.json'),state);
  outcomes.push({approval_id:id,...state});
 }
 return outcomes;
}

export async function approvalProgress(policy,id){
 const status=await policy.status(id);
 const folder=policy.approvalDir(id);
 let grant;
 for(const file of ['consumed.json','grant.json']){
  try{grant=await policy.json(path.join(folder,file));break;}catch(e){if(e.code!=='ENOENT')throw e;}
 }
 const records=await storedTasks(policy.root);
 const task=records.find(t=>t.metadata?.bridge_approval_id===id);
 let dispatch;
 try{dispatch=await policy.json(path.join(folder,'dispatch.json'));}catch(e){if(e.code!=='ENOENT')throw e;}
 return {...status,...(task?{task_id:task.id,task_status:task.status}:{}),auto_submission:{enabled:grant?.autoSubmit===true,state:task?'submitted':dispatch?.state??'waiting',...(dispatch?.error&&!task?{error:dispatch.error}:{})}};
}
