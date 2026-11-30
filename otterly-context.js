// Optional enrichment reads existing monitoring only. No prompt slots, recurring
// monitoring, subscription upgrades, or audits are created by this adapter.
const host=v=>{try{return new URL(/^https?:/.test(v)?v:'https://'+v).hostname.replace(/^www\./,'').toLowerCase();}catch{return '';}};
export function createOtterlyContext({key=process.env.OTTERLY_API_KEY,workspace=process.env.OTTERLY_WORKSPACE_ID,fetcher=fetch}={}){
 const cache=new Map();
 const get=async(path)=>{const r=await fetcher('https://data.otterly.ai/v1'+path,{headers:{Authorization:`Bearer ${key}`},signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error('Otterly status '+r.status);return r.json();};
 return async(report,service)=>{
  if(!key||!workspace)return {status:'not_configured',note:'Моніторинг Otterly не підключено. Поглиблений звіт використовує прямі API чотирьох AI-систем.'};
  const domain=host(report.website),cacheKey=domain+'|'+service;const old=cache.get(cacheKey);if(old&&old.until>Date.now())return old.value;
  const reports=await get('/reports/brand?workspaceId='+encodeURIComponent(workspace));
  const match=(reports.items||[]).find(r=>host(r.brandDomain)===domain&&r.workspaceId===workspace);
  if(!match)return {status:'no_existing_monitoring',note:'Для цього домену ще немає налаштованого моніторингу Otterly.'};
  const list=await get(`/workspaces/${encodeURIComponent(workspace)}/prompts?limit=100`);
  const words=String(service).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w=>w.length>=3);
  const relevant=(list.items||[]).filter(p=>match.promptIds?.includes(p.id)&&p.country==='ua'&&words.some(w=>p.prompt.toLowerCase().includes(w))).slice(0,3);
  if(!relevant.length)return {status:'no_matching_service',note:'Моніторинг домену є; відповідних запитів вибраної послуги не знайдено.'};
  const date=new Date().toISOString().slice(0,10),start=new Date(Date.now()-6*86400000).toISOString().slice(0,10);
  const prompts=await Promise.all(relevant.map(async p=>{const d=await get(`/reports/brand/${encodeURIComponent(match.id)}/prompts/${encodeURIComponent(p.id)}/ai-responses?startDate=${start}&endDate=${date}&country=ua`);return {query:p.prompt,answers:(d.items||[]).filter(a=>a.state==='finished'&&a.content&&a.overviewAvailable!==false).map(a=>({engine:a.engine,text:a.content,checkedAt:a.runDate,citations:a.citations||[],brandMentions:a.brandMentions||[]}))};}));
  const value={status:'available',period:{start,end:date},prompts,note:'Фактичні згадки й джерела з існуючого моніторингу за 7 днів. Згадка не означає рекомендацію; ці дані не змішуються з прямим сканом.'};
  cache.set(cacheKey,{until:Date.now()+3600000,value});return value;
 };
}
