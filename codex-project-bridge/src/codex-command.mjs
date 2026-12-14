import path from 'node:path';
import {homedir} from 'node:os';
import {readdir,stat} from 'node:fs/promises';

// Discover executables only; never run a model or alter sandbox permissions.
export async function resolveCodexCommand(configured,{findCommand,platform=process.platform,localAppData=process.env.LOCALAPPDATA??path.join(homedir(),'AppData','Local')}={}) {
 const command=configured?.trim()||'codex';
 const existing=await findCommand(command);
 if(existing)return existing;
 const desktopPath=/\/OpenAI\/Codex\/bin\/[^/]+\/codex\.exe$/i.test(command.replaceAll('\\','/'));
 if(command!=='codex'&&!desktopPath)throw new Error('設定的 Codex 執行檔不存在：'+command+'。請檢查 codexCommand。');
 if(platform==='win32') {
  const bin=path.join(localAppData,'OpenAI','Codex','bin');
  let entries=[];
  try {entries=await readdir(bin,{withFileTypes:true});}catch(e){if(e.code!=='ENOENT')throw e;}
  const candidates=[];
  for(const entry of entries.filter(e=>e.isDirectory())) {
   const executable=path.join(bin,entry.name,'codex.exe');
   try {
    const info=await stat(executable);
    if(info.isFile()&&await findCommand(executable))candidates.push({executable,mtime:info.mtimeMs});
   }catch(e){if(!['ENOENT','ENOTDIR'].includes(e.code))throw e;}
  }
  candidates.sort((a,b)=>b.mtime-a.mtime||a.executable.localeCompare(b.executable));
  if(candidates.length)return candidates[0].executable;
 }
 const onPath=command==='codex'?undefined:await findCommand('codex');
 if(onPath)return onPath;
 throw new Error('找不到 Codex 執行檔。請確認 Codex 已安裝，再重新啟用橋接插件。');
}
