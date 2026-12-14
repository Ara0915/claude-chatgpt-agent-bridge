import path from 'node:path';
import {access,readFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {resolveCodexCommand} from './codex-command.mjs';
import {syncModels} from './model-sync.mjs';
const root=process.argv[2];if(!root||!path.isAbsolute(root))throw new Error('Absolute control directory required.');
const settings=JSON.parse(await readFile(path.join(root,'settings.json'),'utf8'));
const findCommand=async command=>{
 const candidates=path.isAbsolute(command)?[command]:(process.env.PATH??'').split(path.delimiter).flatMap(dir=>(process.platform==='win32'?['.exe','.cmd','.bat']:['']).map(ext=>path.join(dir,command+ext)));
 for(const file of candidates){try{await access(file,constants.X_OK);return file;}catch{}}
};
const command=await resolveCodexCommand(settings.codexCommand,{findCommand});
const status=await syncModels(root,{command,allowLiveDiscovery:settings.modelSyncLiveDiscovery===true,force:process.argv.includes('--force')});
console.log(JSON.stringify(status));if(status.state==='failed')process.exitCode=1;
