import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {Policy,guardedAdapter,modelSelection,readModelCatalog} from './policy.mjs';
import {resolveCodexCommand} from './codex-command.mjs';
import {resolvePythonRuntime,pythonEnvironment,pythonInstructions} from './python-runtime.mjs';
import {storedTasks,approvalProgress} from './auto-dispatch.mjs';
import {writeFile} from 'node:fs/promises';
import {loadReviewPolicy,withReviewPolicy} from './review-policy.mjs';
import {syncModels} from './model-sync.mjs';
import {createClaudeWorker,claudeSelection,claudeModels,claudeEfforts} from './claude-worker.mjs';

export function codexArgs(mode,selection,root) {
 if(!['read_only','workspace_write'].includes(mode))throw new Error('Invalid permission mode.');
 const args=['--ask-for-approval','never','exec','--ignore-user-config','--ephemeral','--json','--sandbox',mode==='read_only'?'read-only':'workspace-write','--skip-git-repo-check',
  '-c','sandbox_workspace_write.writable_roots=[]','-c','sandbox_workspace_write.network_access=false','-c','sandbox_workspace_write.exclude_tmpdir_env_var=true','-c','sandbox_workspace_write.exclude_slash_tmp=true'];
 // Ignoring user config also removes the Windows backend selection. Without
 // an explicit backend, native Windows CLI can reject even read-only commands.
 if(process.platform==='win32')args.push('-c','windows.sandbox="elevated"');
 args.push('-c','mcp_servers.codex_project_bridge.enabled=false');
 const {model,reasoningEffort}=modelSelection(selection??{},root);
 args.push('--model',model,'-c','model_reasoning_effort='+JSON.stringify(reasoningEffort));
 return args;
}

export async function createBridge(root,{worker,claudeWorker,caller='claude'}={}) {
 if(!['claude','codex'].includes(caller))throw new Error('Unknown bridge caller.');
 const peer=caller==='claude'?'codex':'claude';
 const policy=new Policy(root);
 const settings=await policy.settings();
 const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../vendor/agent-bridge');
 const mod=rel=>import(pathToFileURL(path.join(repo,rel)).href);
 const require=createRequire(path.join(repo,'package.json'));
 const {z}=require('zod');
 const {McpServer}=await import('@modelcontextprotocol/sdk/server/mcp.js');
 const {loadConfig}=await mod('dist/src/config.js');
 const {AgentBridgeBroker}=await mod('dist/src/broker.js');
 const {TaskStore}=await mod('dist/src/store.js');
 const {buildAdapters}=await mod('dist/src/adapters/index.js');
 const {findCommand,runCommand,workerEnvironment}=await mod('dist/src/adapters/command.js');
 const refreshModels=async()=>{const current=await policy.settings();return syncModels(root,{command:await resolveCodexCommand(current.codexCommand,{findCommand}),allowLiveDiscovery:current.modelSyncLiveDiscovery===true});};
 const config=await loadConfig(path.join(repo,'readonly-test.config.json'));
 config.dataDirectory=path.join(root,'sessions',randomUUID());
 config.workspaces={...settings.workspaces};
 config.defaultWorkspace=settings.defaultWorkspace;
 config.maxDelegationDepth=0;
 config.agents.claude.enabled=true;
 config.agents.codex={adapter:'codex-cli',command:settings.codexCommand,enabled:true,timeoutMs:3600000};
 const adapters=buildAdapters(config);
 const cliAdapter=adapters.codex;
 const codex=worker??{
  name:'codex',kind:'codex-cli',isAvailable:async()=>{
   try {
    config.agents.codex.command=await resolveCodexCommand((await policy.settings()).codexCommand,{findCommand});
    return await cliAdapter.isAvailable();
   }catch(e){return {installed:false,commandFound:false,readiness:'unknown',providerCheck:'not performed',detail:e.message};}
  },
  run:async request=>{
   const current=await policy.settings();
   const command=await resolveCodexCommand(current.codexCommand,{findCommand});
   const python=await resolvePythonRuntime(current,request.workspacePath,{findCommand});
   const selection={model:request.task.metadata.bridge_model,reasoningEffort:request.task.metadata.bridge_reasoning_effort};
   const args=codexArgs(request.task.mode,selection,root);
   args.push(request.prompt+'\n\nBridge constraints: Stay within the selected project. Never edit the bridge settings or approvals. Do not delegate again. Do not submit cluster jobs, download datasets, install dependencies, or launch long training unless separately authorized by the human. Write permission applies only to the approved task; stop and report if its scope changes.');
   args[args.length-1]+='\n\n'+pythonInstructions(python);
   request.signal.throwIfAborted();
   const completed=await runCommand({command,args,cwd:request.workspacePath,signal:request.signal,timeoutMs:3600000,env:pythonEnvironment(workerEnvironment('codex'),python),completionMarker:'"type":"turn.completed"'});
   if(completed.exitCode!==0)throw new Error(`Codex exited with ${completed.exitCode}: ${completed.stderr.trim()}`);
   const events=completed.stdout.split(/\r?\n/).flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
   const failure=events.findLast(e=>e.type==='turn.failed'||e.type==='error');
   if(failure)throw new Error(failure.message??'Codex task failed.');
   const output=events.filter(e=>e.type==='item.completed'&&e.item?.type==='agent_message').map(e=>e.item.text?.trim()).filter(Boolean).at(-1);
   if(!output)throw new Error('Codex returned no final result.');
   return {output,metadata:{requested_model:selection.model,reasoning_effort:selection.reasoningEffort,python_command:python.executablePath??'not found',model_selection:'explicit CLI --model; backend identity not independently reported'}};
  }
 };
 const claude=claudeWorker??createClaudeWorker({policy,findCommand,runCommand,workerEnvironment});
 adapters.codex=guardedAdapter(withReviewPolicy(codex),policy);
 adapters.claude=guardedAdapter(withReviewPolicy(claude),policy);
 const broker=new AgentBridgeBroker(config,new TaskStore(path.join(config.dataDirectory,'tasks.json')),adapters);
 await broker.initialize();
 const server=new McpServer({name:'codex-project-bridge',version:'1.3.0'},{instructions:`This connection delegates from ${caller} to ${peer}. Workspaces are managed by the human. Default mode is read_only. For writes, request_write_approval creates a pending request and the human manager grants and dispatches it. Poll get_write_approval for task_id, then get_task for the result. Never approve yourself, edit bridge controls, or submit a second copy.`});
 const result=(value,isError=false)=>({content:[{type:'text',text:JSON.stringify(value,null,2)}],structuredContent:Array.isArray(value)?{data:value}:value,isError});
 const handled=fn=>async input=>{try{return result(await fn(input));}catch(e){return result({error:e.message},true);}};
 const agent=z.enum(['claude','codex']);
 const taskSchema={task:z.string().min(1),workspace:z.string().min(1).optional(),context:z.string().optional(),success_criteria:z.array(z.string()).max(20).optional(),source_agent:agent.optional(),target_agent:agent.optional()};
 const inputOf=(i,targetAgent)=>({task:i.task,workspace:i.workspace,context:i.context,successCriteria:i.success_criteria,targetAgent});
 const targetOf=i=>{
  if((i.source_agent&&i.source_agent!==caller)||(i.target_agent&&i.target_agent!==peer))throw new Error(`目前連線只接受 ${caller} → ${peer}。`);
  return peer;
 };
 server.registerTool('agent_bridge_capabilities',{inputSchema:{},annotations:{readOnlyHint:true}},handled(async()=>{
  const modelSync=worker?{state:'not run in mock tests'}:await refreshModels().catch(error=>({state:'failed',error:error.message}));
  const fresh=await policy.settings();
  const review=await loadReviewPolicy();
  const python=await resolvePythonRuntime(fresh,fresh.workspaces[fresh.defaultWorkspace],{findCommand});
  let codexSelection;
  try { codexSelection=modelSelection(fresh,root); }
  catch(error){codexSelection={model:fresh.model,reasoningEffort:fresh.reasoningEffort,modelSelectionError:error.message};}
  return {
   protocol:'MCP',version:'1.3.0',caller,targetAgent:peer,
   agents:{codex:await codex.isAvailable(),claude:{...await claude.isAvailable(),...claudeSelection(fresh),modelOptions:claudeModels,effortOptions:claudeEfforts}},
   python,modelSync,reviewPolicy:{enabled:true,version:review.version,sha256:review.sha256},
   ...codexSelection,modelSelection:'explicit CLI --model; selection captured at submission',modelOptions:readModelCatalog(root),
   workspaces:fresh.workspaces,defaultWorkspace:fresh.defaultWorkspace,defaultMode:'read_only',
   supportedModes:['read_only','workspace_write'],
   writeAuthorization:'OFF by default. One exact task, agent, folder and model. Human GUI approval expires after 8 hours; revocation is monitored.',
   manager_script:path.join(root,'Manage-CodexBridge.ps1'),
   autoDispatch:{trigger:'human GUI approval only',background:true,queue:'one task at a time in the automatic service',requiresClaudeFollowup:false},
   execution:'asynchronous; get_write_approval returns task_id; get_task reads persisted local session results'
  };
 }));
 server.registerTool('request_write_approval',{description:`Request human approval for one write task from ${caller} to ${peer}. The manager dispatches it after approval.`,inputSchema:taskSchema,annotations:{readOnlyHint:false,destructiveHint:false}},handled(async i=>{
  const target=targetOf(i);
  const availability=await adapters[target].isAvailable();
  if(!availability.installed)throw new Error(availability.detail);
  return policy.request(inputOf(i,target));
 }));
 server.registerTool('get_write_approval',{inputSchema:{approval_id:z.string().uuid()},annotations:{readOnlyHint:true}},handled(i=>approvalProgress(policy,i.approval_id)));
 const submitTask=async(i,{autoSubmission=false}={})=>{
  const targetAgent=autoSubmission?(i.target_agent??'codex'):targetOf(i);
  const sourceAgent=targetAgent==='claude'?'codex':'claude';
  const input=inputOf(i,targetAgent);
  let snapshot=await policy.snapshot(input);
  if(i.mode==='workspace_write'){
   if(!i.approval_id)throw new Error('寫入權限預設關閉。請先 request_write_approval，再由使用者在管理視窗允許。');
   if(!autoSubmission){
    let grant;
    try{grant=await policy.json(path.join(policy.approvalDir(i.approval_id),'grant.json'));}catch(e){if(e.code!=='ENOENT')throw e;}
    if(grant?.autoSubmit===true)throw new Error('此授權已選擇自動派送，不需 delegate_task。請用 get_write_approval 取得 task_id，再用 get_task 查詢。');
   }
   const availability=await adapters[targetAgent].isAvailable();
   if(!availability.installed)throw new Error(availability.detail);
   snapshot=await policy.reserve(input,i.approval_id);
  }
  // Paths are captured and rechecked at worker start, including queued tasks.
  config.workspaces={...(await policy.settings()).workspaces};
  const queued=await broker.delegate({sourceAgent,targetAgent,workspace:snapshot.workspace,mode:i.mode,task:snapshot.task,context:snapshot.context,successCriteria:snapshot.successCriteria,metadata:{bridge_workspace_path:snapshot.workspacePath,bridge_model:snapshot.model,bridge_reasoning_effort:snapshot.reasoningEffort,...(autoSubmission?{bridge_auto_submit:true}:{}),...(i.mode==='workspace_write'?{bridge_approval_id:i.approval_id}:{})}});
  if(i.mode==='workspace_write')await policy.validate(input,i.approval_id,'consumed.json').catch(async e=>{await broker.cancel(queued.id);throw e;});
  return {id:queued.id,status:queued.status,targetAgent:queued.targetAgent,model:snapshot.model,reasoningEffort:snapshot.reasoningEffort};
 };
 server.registerTool('delegate_task',{description:`Delegate from ${caller} to ${peer}. Use the default read-only mode for review. For write tasks approved through the manager, query get_write_approval for task_id.`,inputSchema:{...taskSchema,mode:z.enum(['read_only','workspace_write']).default('read_only'),approval_id:z.string().uuid().optional()},annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:true}},handled(i=>submitTask(i)));
 server.registerTool('get_task',{inputSchema:{task_id:z.string().uuid()},annotations:{readOnlyHint:true}},handled(async i=>{const task=await broker.get(i.task_id)??(await storedTasks(root)).find(t=>t.id===i.task_id);if(!task)throw new Error('Task not found in local bridge records.');return task;}));
 server.registerTool('list_tasks',{inputSchema:{limit:z.number().int().min(1).max(200).default(50)},annotations:{readOnlyHint:true}},handled(i=>broker.list({limit:i.limit})));
 server.registerTool('cancel_task',{inputSchema:{task_id:z.string().uuid()},annotations:{readOnlyHint:false,destructiveHint:true}},handled(async i=>{
  if(await broker.get(i.task_id))return broker.cancel(i.task_id);
  const task=(await storedTasks(root)).find(t=>t.id===i.task_id);
  if(!task?.metadata?.bridge_auto_submit)throw new Error('此任務不屬於目前連線或自動派送服務；請使用管理視窗撤回其寫入授權。');
  if(!['queued','running'].includes(task.status))return task;
  await writeFile(path.join(policy.approvalDir(task.metadata.bridge_approval_id),'cancel-request.json'),JSON.stringify({task_id:task.id,requestedAt:new Date().toISOString()}));
  return {...task,cancellation_requested:true};
 }));
 return {server,broker,policy,repo,submitTask,refreshModels};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 const root=process.env.CODEX_PROJECT_BRIDGE_HOME??path.join(homedir(),'.codex-project-bridge');
 const caller=process.argv.includes('--caller=codex')?'codex':'claude';
 const {server,broker,repo}=await createBridge(root,{caller});
 const {StdioServerTransport}=await import('@modelcontextprotocol/sdk/server/stdio.js');
 await server.connect(new StdioServerTransport());
 process.stdin.once('end',async()=>{
  const tasks=await broker.list({limit:200});
  await Promise.allSettled(tasks.filter(t=>['queued','running'].includes(t.status)).map(t=>broker.cancel(t.id)));
  process.exit(0);
 });
}
