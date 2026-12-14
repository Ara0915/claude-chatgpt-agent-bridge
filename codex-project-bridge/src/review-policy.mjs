import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';

export async function loadReviewPolicy(file=new URL('./review-policy.json',import.meta.url)){
 const raw=await readFile(file,'utf8');
 const policy=JSON.parse(raw);
 if(policy.schemaVersion!==1||typeof policy.version!=='string'||!policy.version||!Array.isArray(policy.rules)||!policy.rules.length||policy.rules.some(rule=>typeof rule!=='string'||!rule.trim()))throw new Error('橋接器審核規則缺少或格式無效，任務未啟動。');
 return {version:policy.version,sha256:createHash('sha256').update(raw).digest('hex'),instructions:'\n\n必要審核準則（由橋接器獨立附加，不依賴委派者是否轉述）：\n'+policy.rules.map((rule,i)=>`${i+1}. ${rule}`).join('\n')};
}

export function withReviewPolicy(adapter,{load=loadReviewPolicy}={}){
 return {name:adapter.name,kind:adapter.kind,isAvailable:()=>adapter.isAvailable(),run:async request=>{
  const review=await load();
  const result=await adapter.run({...request,prompt:request.prompt+review.instructions});
  return {...result,metadata:{...result.metadata,review_policy_version:review.version,review_policy_sha256:review.sha256}};
 }};
}
