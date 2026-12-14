import {mkdir,writeFile,readFile,access,cp,readdir} from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const home=process.env.CODEX_PROJECT_BRIDGE_HOME??path.join(homedir(),'.codex-project-bridge');
await mkdir(home,{recursive:true});
let command='codex';
if(process.platform==='win32'){
 const bins=path.join(homedir(),'AppData/Local/OpenAI/Codex/bin');
 try {
  const versions=(await readdir(bins,{withFileTypes:true})).filter(e=>e.isDirectory()).map(e=>e.name);
  for(const version of versions.reverse()){
   const candidate=path.join(bins,version,'codex.exe');
   try{await access(candidate);command=candidate;break;}catch{}
  }
 }catch{}
}
const settings=path.join(home,'settings.json');
try{await access(settings);}catch(e){if(e.code!=='ENOENT')throw e;await writeFile(settings,JSON.stringify({schemaVersion:1,model:'gpt-6.1-sol',reasoningEffort:'medium',defaultWorkspace:'project',workspaces:{project:process.cwd()},codexCommand:command},null,2));}
const existing=JSON.parse(await readFile(settings,'utf8'));
if(existing.model===undefined||existing.reasoningEffort===undefined){
 existing.model??='gpt-6.1-sol';existing.reasoningEffort??='medium';
 await writeFile(settings,JSON.stringify(existing,null,2));
}
const manager=await readFile(path.join(repo,'bin/Manage-CodexBridge.ps1'),'utf8');
const autoStarter=await readFile(path.join(repo,'bin/Start-AutoDispatch.ps1'),'utf8');
await writeFile(path.join(home,'Start-AutoDispatch.ps1'),'\ufeff'+autoStarter.replace(/^\ufeff/,''));
await writeFile(path.join(home,'auto-launch.json'),JSON.stringify({nodeCommand:process.execPath,autoServicePath:path.join(repo,'src/auto-service.mjs'),modelSyncPath:path.join(repo,'src/sync-models-cli.mjs')},null,2));
await writeFile(path.join(home,'Enable-DailyModelSync.ps1'),'\ufeff'+await readFile(path.join(repo,'bin/Enable-DailyModelSync.ps1'),'utf8'));
await writeFile(path.join(home,'Run-ModelSync.ps1'),'\ufeff'+await readFile(path.join(repo,'bin/Run-ModelSync.ps1'),'utf8'));
await cp(path.join(repo,'src/models.json'),path.join(home,'models.json'));
await cp(path.join(repo,'src/claude-models.json'),path.join(home,'claude-models.json'));
await writeFile(path.join(home,'Manage-CodexBridge.ps1'),'\ufeff'+manager.replace(/^\ufeff/,''));
await mkdir(path.join(repo,'.claude-plugin'),{recursive:true});
await writeFile(path.join(repo,'.claude-plugin/plugin.json'),JSON.stringify({name:'codex-project-bridge',version:'1.3.0',description:'Delegate local Codex tasks; read-only by default, one-task writes require human approval.',license:'MIT'},null,2));
await writeFile(path.join(repo,'.mcp.json'),JSON.stringify({mcpServers:{'codex-project-bridge':{command:process.execPath,args:[path.join(repo,'src/server.mjs')],env:{CODEX_PROJECT_BRIDGE_HOME:home}}}},null,2));
await writeFile(path.join(home,'Open-Manager.cmd'),'@echo off\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File "'+path.join(home,'Manage-CodexBridge.ps1')+'"\r\n');
console.log('Setup complete. Settings and approvals: '+home);
console.log('Windows manager: '+path.join(home,'Open-Manager.cmd'));
