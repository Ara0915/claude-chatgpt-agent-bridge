import path from 'node:path';
import {homedir} from 'node:os';
import {readdir,stat,access} from 'node:fs/promises';
import {constants} from 'node:fs';

// Only locate interpreters. Do not install packages, run project code, or relax permissions.
export async function resolvePythonRuntime(settings={},workspacePath,{platform=process.platform,home=homedir(),localAppData=process.env.LOCALAPPDATA??path.join(home,'AppData','Local'),findCommand}={}) {
 const executable=async file=>{
  try{return (await stat(file)).isFile()&&(await access(file,constants.X_OK),true);}catch{return false;}
 };
 const result=(file,source)=>({found:true,executablePath:file,source,readiness:'executable path found; worker execution and project dependencies not verified'});
 const configured=settings.pythonCommand?.trim();
 if(configured){
  const resolved=path.isAbsolute(configured)?(await executable(configured)?configured:undefined):await findCommand?.(configured);
  if(!resolved||/^(?:py(?:\.exe)?|pythonw(?:\.exe)?)$/i.test(path.basename(resolved)))return {found:false,source:'configured',detail:'pythonCommand must resolve to a Python console interpreter, not the py launcher.'};
  return result(resolved,'configured');
 }
 if(workspacePath){
  for(const dir of ['.venv','venv']){
   const file=path.join(workspacePath,dir,platform==='win32'?'Scripts':'bin',platform==='win32'?'python.exe':'python');
   if(await executable(file))return result(file,'workspace environment');
  }
 }
 const validPath=file=>file&&!/\/Microsoft\/WindowsApps\//i.test(file.replaceAll('\\','/'))&&/^python(?:3(?:\.\d+)?)?(?:\.exe)?$/i.test(path.basename(file));
 for(const command of platform==='win32'?['python','python3']:['python3','python']){
  const file=await findCommand?.(command);
  if(validPath(file))return result(file,'PATH');
 }
 if(platform==='win32'){
  const pythonRoot=path.join(localAppData,'Programs','Python');
  let entries=[];
  try{entries=await readdir(pythonRoot,{withFileTypes:true});}catch(e){if(e.code!=='ENOENT')throw e;}
  const candidates=[];
  for(const entry of entries.filter(e=>e.isDirectory()&&/^Python\d+/i.test(e.name))){
   const file=path.join(pythonRoot,entry.name,'python.exe');
   if(await executable(file))candidates.push({file,mtime:(await stat(file)).mtimeMs});
  }
  candidates.sort((a,b)=>b.mtime-a.mtime||a.file.localeCompare(b.file));
  if(candidates.length)return result(candidates[0].file,'user Python installation');
 }
 const bundled=path.join(home,'.cache','codex-runtimes','codex-primary-runtime','dependencies','python',platform==='win32'?'python.exe':'bin/python3');
 if(await executable(bundled))return result(bundled,'Codex bundled runtime');
 return {found:false,source:'discovery',detail:'No Python interpreter found. No package installation or permission change was attempted.'};
}

export function pythonEnvironment(base,python,{platform=process.platform}={}){
 const env={...base,PYTHONDONTWRITEBYTECODE:'1'};
 if(!python.found)return env;
 const pathKeys=Object.keys(env).filter(key=>platform==='win32'?key.toUpperCase()==='PATH':key==='PATH');
 const previous=pathKeys.length?env[pathKeys[0]]:'';
 for(const key of pathKeys)delete env[key];
 env[platform==='win32'?'Path':'PATH']=[path.dirname(python.executablePath),previous].filter(Boolean).join(platform==='win32'?';':':');
 env.AGENT_BRIDGE_PYTHON=python.executablePath;
 return env;
}

export function pythonInstructions(python){
 const common='Python availability is environment information, not authorization to execute code. Respect task instructions such as "do NOT run code". Read-only tasks may perform non-writing checks only; file changes still require the approved workspace_write task. Do not install packages or broaden sandbox permissions. If launch is denied or a module is missing, report the exact command/error and interpreter used; do not claim execution succeeded.';
 return python.found?`Python runtime: ${JSON.stringify(python.executablePath)} (${python.source}). Use this console interpreter by its full path, with -B to avoid bytecode writes. Do not rely on Windows py/py.exe or Microsoft Store aliases. The interpreter directory is prepended to the worker PATH. Project dependencies are not guaranteed; use a project environment or human-configured pythonCommand when necessary. ${common}`:`Python discovery: ${python.detail} ${common}`;
}
