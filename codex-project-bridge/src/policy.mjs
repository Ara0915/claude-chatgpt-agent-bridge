import {readFile,writeFile,mkdir,rename,stat,realpath,access,open} from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {claudeSelection} from './claude-worker.mjs';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const within=(child,parent)=>{const rel=path.relative(parent,child);return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));};
export const modelCatalog=JSON.parse(readFileSync(new URL('./models.json',import.meta.url),'utf8')).models;
export const supportedModels=modelCatalog.map(m=>m.id);
export function modelSelection(settings) {
 const fresh=JSON.parse(readFileSync(new URL('./models.json',import.meta.url),'utf8')).models;
 modelCatalog.splice(0,modelCatalog.length,...fresh);supportedModels.splice(0,supportedModels.length,...fresh.map(m=>m.id));
 const model=settings.model?.trim();
 if(!model||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(model))throw new Error('請先在管理視窗設定明確的模型名稱。');
 if(!supportedModels.includes(model))throw new Error('模型不在支援選單內，任務未執行。請在管理視窗重新選擇模型。');
 if(modelCatalog.find(m=>m.id===model).available===false)throw new Error('此模型尚未出現在目前 Codex 可用清單。請更新 Codex CLI（6.3 Astra 需 0.177.1 以上）後同步模型；不會自動改用其他模型。');
 const reasoningEffort=settings.reasoningEffort??'medium';
 if(!modelCatalog.find(m=>m.id===model).reasoningEfforts.includes(reasoningEffort))throw new Error('此模型不支援所選推理強度，任務未執行。');
 return {model,reasoningEffort};
}
export class Policy {
 constructor(root,{now=()=>Date.now()}={}) {this.root=root;this.now=now;}
 async settings() {
  const value=JSON.parse(await readFile(path.join(this.root,'settings.json'),'utf8'));
  if(!value.workspaces||!Object.hasOwn(value.workspaces,value.defaultWorkspace))throw new Error('設定缺少預設工作區。請開啟管理視窗。');
  return value;
 }
 async snapshot(input) {
  const settings=await this.settings();
  const workspace=input.workspace??settings.defaultWorkspace;
  if(!Object.hasOwn(settings.workspaces,workspace))throw new Error('未設定此工作區。請在管理視窗新增資料夾。');
  const configured=settings.workspaces[workspace];
  if(typeof configured!=='string'||!path.isAbsolute(configured))throw new Error('工作區必須使用完整路徑。');
  const workspacePath=await realpath(configured);
  if(!(await stat(workspacePath)).isDirectory())throw new Error('工作區不是資料夾。');
  const task=input.task.trim();
  const context=(input.context??'').trim();
  const successCriteria=(input.successCriteria??[]).map(s=>s.trim()).filter(Boolean);
  if(!task||task.length+context.length+successCriteria.join('').length>50000)throw new Error('任務內容空白或超過 50000 字元。');
  const targetAgent=input.targetAgent??'codex';
  if(!['codex','claude'].includes(targetAgent))throw new Error('不支援的執行端。');
  const selection=targetAgent==='claude'?claudeSelection(settings):modelSelection(settings);
  // The original Codex fingerprint stays compatible with existing grants.
  const route=targetAgent==='claude'?{sourceAgent:'codex',targetAgent}:{};
  const snapshot={workspace,workspacePath,task,context,successCriteria,...selection,...route};
  return {...snapshot,fingerprint:createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')};
 }
 approvalDir(id) {if(!uuid.test(id))throw new Error('授權 ID 格式無效。');return path.join(this.root,'approvals',id);}
 async json(file) {return JSON.parse(await readFile(file,'utf8'));}
 async exists(file) {try{await access(file);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
 async protectControl(workspacePath) {
  const root=await realpath(this.root);
  if(within(root,workspacePath)||within(workspacePath,root))throw new Error('此資料夾包含橋接器的控制設定，不能授予寫入權限。請選擇個別專案資料夾。');
 }
 async request(input) {
  const snapshot=await this.snapshot(input);
  await this.protectControl(snapshot.workspacePath);
  const id=randomUUID();
  const dir=this.approvalDir(id);
  await mkdir(dir,{recursive:true});
  const targetAgent=snapshot.targetAgent??'codex';
  const request={id,...snapshot,targetAgent,createdAt:new Date(this.now()).toISOString(),requestExpiresAt:new Date(this.now()+30*60000).toISOString()};
  await writeFile(path.join(dir,'request.json'),JSON.stringify(request,null,2),{flag:'wx'});
  return {approval_id:id,status:'pending_human_approval',target_agent:targetAgent,workspace:snapshot.workspace,workspace_path:snapshot.workspacePath,task:snapshot.task,manager_script:path.join(this.root,'Manage-CodexBridge.ps1'),instruction:'請使用者親自在新版管理視窗按「允許並開始執行」。人類允許後會自動派送。以 get_write_approval 查詢 task_id，再用 get_task 取結果，不要重複 delegate_task。發起端不得自行開啟授權程式、批准或修改橋接控制檔。'};
 }
 async validate(input,id,file='grant.json') {
  const snapshot=await this.snapshot(input);
  await this.protectControl(snapshot.workspacePath);
  const dir=this.approvalDir(id);
  if(await this.exists(path.join(dir,'revoked')))throw new Error('寫入授權已撤回。');
  const request=await this.json(path.join(dir,'request.json'));
  let grant;
  try {grant=await this.json(path.join(dir,file));}catch(e){if(e.code==='ENOENT')throw new Error('尚未獲得使用者授權，或此授權已使用。請開啟管理視窗。');throw e;}
  if(request.id!==id||grant.requestId!==id||request.fingerprint!==snapshot.fingerprint||grant.fingerprint!==snapshot.fingerprint)throw new Error('授權與任務內容或資料夾不相符，需重新申請。');
  const expiry=Date.parse(grant.expiresAt);
  const approved=Date.parse(grant.approvedAt);
  if(!Number.isFinite(expiry)||!Number.isFinite(approved)||approved>this.now()+1000||approved>Date.parse(request.requestExpiresAt)||expiry<=this.now()||expiry<=approved||expiry-approved>480*60000)throw new Error('寫入授權已過期或格式無效。');
  return snapshot;
 }
 async reserve(input,id) {
  const snapshot=await this.validate(input,id);
  const dir=this.approvalDir(id);
  // Exclusive creation provides a single-use reservation across MCP sessions.
  let lock;
  try {lock=await open(path.join(dir,'reserved.lock'),'wx');}
  catch(e){if(e.code==='EEXIST')throw new Error('此授權已被使用。');throw e;}
  await lock.close();
  await rename(path.join(dir,'grant.json'),path.join(dir,'consumed.json'));
  return snapshot;
 }
 async status(id) {
  const dir=this.approvalDir(id);
  const request=await this.json(path.join(dir,'request.json'));
  let status='pending_human_approval';
  if(await this.exists(path.join(dir,'revoked')))status='revoked';
  else if(await this.exists(path.join(dir,'consumed.json')))status='consumed';
  else if(await this.exists(path.join(dir,'grant.json'))) {
   const grant=await this.json(path.join(dir,'grant.json'));
   status=Date.parse(grant.expiresAt)>this.now()?'approved':'expired';
  } else if(Date.parse(request.requestExpiresAt)<=this.now())status='expired';
  return {approval_id:id,status,target_agent:request.targetAgent??'codex',workspace:request.workspace,task:request.task};
 }
}

export function guardedAdapter(adapter,policy) {
 return {name:adapter.name,kind:adapter.kind,isAvailable:()=>adapter.isAvailable(),run:async request=>{
  const input={workspace:request.task.workspace,task:request.task.task,context:request.task.context,successCriteria:request.task.successCriteria,targetAgent:request.task.targetAgent};
  const snapshot=await policy.snapshot(input);
  if(snapshot.workspacePath!==request.task.metadata.bridge_workspace_path)throw new Error('工作區路徑已改變，請重新提交任務。');
  const actual={...request,workspacePath:snapshot.workspacePath};
  if(request.task.mode==='read_only')return adapter.run(actual);
  const id=request.task.metadata.bridge_approval_id;
  if(!id)throw new Error('寫入任務缺少使用者授權。');
  await policy.validate(input,id,'consumed.json');
  const controller=new AbortController();
  let revocation;
  let checking=false;
  const timer=setInterval(async()=>{
   if(checking)return;
   checking=true;
   try {await policy.validate(input,id,'consumed.json');}
   catch(e){revocation=e;controller.abort();}
   finally {checking=false;}
  },500);
  try {
   const result=await adapter.run({...actual,signal:AbortSignal.any([request.signal,controller.signal])});
   if(revocation)throw revocation;
   return result;
  } catch(e) {throw revocation??e;}
  finally {clearInterval(timer);}
 }};
}
