import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {dueGeoNotice,marketingAllowed} from './geo-v4.js';
import {geoNativeTarget} from './geo-native.js';
const hash=s=>createHash('sha256').update(String(s)).digest('hex');
const done=new Set(['ready','failed','interrupted','limit_reached']);
const enabled=(key,state)=>process.env[key]==='true'||(process.env[key]==='owner'&&state?.isTest===true);
export class GeoDispatch {
 constructor(store,{clock=Date.now,base=process.env.RENDER_EXTERNAL_URL,panelEnabled=s=>enabled('GEO_PANEL_SYNC_ENABLED',s),pdfEnabled=s=>enabled('GEO_AUDIT_PDF_ENABLED',s)}={}){this.store=store;this.db=store.db;this.clock=clock;this.base=base;this.panelEnabled=panelEnabled;this.pdfEnabled=pdfEnabled;}
 async init(){await this.db.query(`CREATE TABLE IF NOT EXISTS geo_dispatch (
  id TEXT PRIMARY KEY,token TEXT NOT NULL REFERENCES ai_visibility_reports(token),subject TEXT NOT NULL,
  revision INTEGER NOT NULL,kind TEXT NOT NULL,payload JSONB NOT NULL,status TEXT NOT NULL DEFAULT 'queued',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(token,revision,kind))`);}
 async queue(token,subject,session,notice,uniqueKind=notice.kind){
  if(session.state.flowVersion===5&&['offer','reminder'].includes(notice.kind)){uniqueKind='short:'+uniqueKind;notice={...notice,flowVersion:5};}
  const id=randomUUID(),capability=randomBytes(32).toString('hex');
  const {rows}=await this.db.query(`INSERT INTO geo_dispatch(id,token,subject,revision,kind,payload) VALUES ($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT DO NOTHING RETURNING id`,[id,token,subject,session.revision,uniqueKind,JSON.stringify({...notice,capability,capabilityHash:hash(capability)})]);
  return rows[0]?.id;
 }
 async find(id,capability){if(typeof id!=='string'||typeof capability!=='string'||capability.length!==64)return null;return (await this.db.query(`SELECT * FROM geo_dispatch WHERE id=$1 AND payload->>'capabilityHash'=$2`,[id,hash(capability)])).rows[0]||null;}
 async mark(id,status){await this.db.query(`UPDATE geo_dispatch SET status=$2,updated_at=NOW() WHERE id=$1`,[id,status]);}
 async retryPanel(item){const attempts=Number(item.payload.attempts||0)+1;await this.db.query(`UPDATE geo_dispatch SET status=$2,payload=payload || $3::jsonb,updated_at=NOW() WHERE id=$1 AND status='claimed'`,[item.id,attempts<4?'queued':'needs_review',JSON.stringify({attempts,notBefore:this.clock()+1500})]);}
 async queuePanel(token,subject,session){if(session.state.version===4&&this.panelEnabled(session.state))await this.queue(token,subject,session,{kind:'panel',requestedAt:this.clock(),notBefore:this.clock()+1200});}
 async prepare(id,capability){
  const item=await this.find(id,capability);if(!item||!['sending','queued'].includes(item.status))return {ok:false};
  const session=await this.store.get(item.token,item.subject);if(!session||session.revision!==item.revision)return {ok:false};
  const service=['result','panel','progress'].includes(item.payload.kind);
  if(!service&&session.state.flowVersion!==5)return {ok:false};
  if(!service&&!marketingAllowed(session.state,this.clock()))return {ok:false};
  return {ok:true,chatId:session.state.telegramChatId,botId:'6ab386e5289bd2c2e50e2e98'};
 }
 async claim(id,capability,{contactId,providerStatus,pausedUntil,reportToken}={}){
  const item=await this.find(id,capability);if(!item)return {ok:false};
  const session=await this.store.get(item.token,item.subject);if(!session||session.revision!==item.revision)return {ok:false};
  if(reportToken!==item.token)return {ok:false};
  const providerPaused=pausedUntil&&new Date(pausedUntil).getTime()>this.clock();
  if(Number(providerStatus)!==1||providerPaused||!/^[a-f0-9]{24}$/.test(String(contactId))){await this.db.query(`UPDATE geo_dispatch SET status='suppressed',updated_at=NOW() WHERE id=$1 AND status IN ('queued','sending')`,[id]);return {ok:false};}
  const service=['result','panel','progress'].includes(item.payload.kind);
  const kind=item.payload.kind;
  if(!service){
   const due=dueGeoNotice(session.state,this.clock());
   if(session.state.flowVersion!==5||item.payload.flowVersion!==5||!due||due.kind!==kind||due.stage!==item.payload.stage){await this.mark(id,'obsolete');return {ok:false};}
  }
  if(!service&&!marketingAllowed(session.state,this.clock()))return {ok:false};
  if(kind==='reminder'&&this.clock()-session.state.stepAt>=10*60000)return {ok:false};
  const locked=await this.db.query(`UPDATE geo_dispatch SET status='claimed',updated_at=NOW() WHERE id=$1 AND status IN ('queued','sending') RETURNING id`,[id]);if(!locked.rows.length)return {ok:false};
  if(['panel','progress'].includes(item.payload.kind)){
   if(item.payload.kind==='progress'&&session.state.stage!=='audit')return {ok:false};
   await this.db.query(`UPDATE geo_funnel_sessions SET state=state || $3::jsonb WHERE token=$1 AND subject=$2`,[item.token,item.subject,JSON.stringify({sendpulseContactId:contactId})]);
   return {ok:true,deliveryType:'panel',contactId};
  }
  if(kind==='result'){
   const job=await this.store.job(item.token);
   if(job?.status==='ready'&&this.pdfEnabled(session.state)){
    if(session.state.stage!=='audit'||session.state.pdfDelivered)return {ok:false};
    await this.db.query(`UPDATE geo_funnel_sessions SET state=state || $3::jsonb WHERE token=$1 AND subject=$2`,[item.token,item.subject,JSON.stringify({sendpulseContactId:contactId})]);
    return {ok:true,deliveryType:'pdf',contactId,pdfUrl:`${this.base}/geo/${item.token}/audit.pdf`,pdfCaption:`📄 Поглиблений AI-аналіз послуги «${String(job.data.service).slice(0,150)}».\n\nУ PDF: рекомендації чотирьох AI-систем, конкуренти, повнота перевірки та пріоритетні дії.`,...geoNativeTarget()};
   }
  }
  const s=structuredClone(session.state),now=this.clock();
  if(kind==='offer'){
   if(s.seen.includes(item.payload.stage))return {ok:false};
   if(['custom','needfree'].includes(s.stage))s.pendingInput=s.stage;
   if(!s.previous)s.previous={stage:s.stage,topic:s.topic,answers:structuredClone(s.answers)};s.stage=item.payload.stage;s.seen.push(s.stage);s.stepAt=now;s.stepId++;s.notice=null;s.resultNotice=false;
  }else if(kind==='reminder'){s.reminded.push(s.stepId);s.notice='reminder';}
  else {s.stage='offer';s.resultNotice=true;s.stepAt=now;s.stepId++;s.notice=null;}
  if(kind!=='result')s.autoCount++;
  s.dispatchId=id;s.sendpulseContactId=contactId;
  const saved=await this.store.save(item.token,item.subject,session.revision,s);if(!saved)return {ok:false};
  return {ok:true,deliveryType:'flow',contactId,...geoNativeTarget()};
 }
 async pdfReceipt(id,capability,provider){
  const item=await this.find(id,capability);if(!item||item.kind!=='result'||item.status!=='pdf_sending')return {ok:false};
  if(provider?.success!==true||!Number.isSafeInteger(provider.messageId)||provider.messageId<1){await this.mark(id,'needs_review');return {ok:false};}
  const session=await this.store.get(item.token,item.subject);if(!session||session.revision!==item.revision||session.state.stage!=='audit')return {ok:false};
  const s=structuredClone(session.state);s.pdfDelivered=true;s.pdfAcceptedAt=new Date(this.clock()).toISOString();s.stage='offer';s.resultNotice=false;s.stepAt=this.clock();s.stepId++;s.notice=null;
  if(provider.messageId)s.auditPdfMessageId=provider.messageId;
  const saved=await this.store.save(item.token,item.subject,session.revision,s);if(!saved)return {ok:false};
  await this.mark(id,'pdf_accepted');return {ok:true};
 }
 async receipt(id,capability,accepted){const item=await this.find(id,capability);if(item)await this.db.query(`UPDATE geo_dispatch SET status=$2,updated_at=NOW() WHERE id=$1 AND status='claimed'`,[id,accepted?'accepted':'needs_review']);return {ok:true};}
 async scan(){
  const {rows}=await this.db.query(`SELECT token,subject,state,revision FROM geo_funnel_sessions WHERE state->>'version'='4' AND state ? 'telegramChatId' AND updated_at>NOW()-INTERVAL '1 day' ORDER BY updated_at DESC LIMIT 100`);
  for(const row of rows){
   const job=row.state.stage==='audit'?await this.store.job(row.token):null;
   if(row.state.stage==='audit'&&done.has(job?.status))await this.queue(row.token,row.subject,row,{kind:'result',stage:'offer'});
   else if(row.state.stage==='audit'&&this.panelEnabled(row.state)){
    const bucket=Math.floor(this.clock()/30000);
    await this.queue(row.token,row.subject,row,{kind:'progress',bucket,notBefore:this.clock()},'progress:'+bucket);
   }
   else {const notice=dueGeoNotice(row.state,this.clock());if(notice)await this.queue(row.token,row.subject,row,notice);}
  }
 }
 async pending(){return (await this.db.query(`SELECT * FROM geo_dispatch WHERE status='queued' AND COALESCE((payload->>'notBefore')::bigint,0)<=$1 ORDER BY created_at LIMIT 10`,[this.clock()])).rows;}
 async attempt(id){return (await this.db.query(`UPDATE geo_dispatch SET status='sending',updated_at=NOW() WHERE id=$1 AND status='queued' RETURNING id`,[id])).rows.length===1;}
}
export function createGeoDispatchWorker({dispatch,url=process.env.GEO_DISPATCH_WEBHOOK,fetcher=fetch}) {
 let busy=false;return async()=>{if(busy||!url)return;busy=true;try{
  await dispatch.scan();
  for(const item of await dispatch.pending()){
   if(!await dispatch.attempt(item.id))continue;
   try{const r=await fetcher(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({dispatch_id:item.id,capability:item.payload.capability}),signal:AbortSignal.timeout(10000)});if(!r.ok)console.warn('GEO Make dispatch needs review');}
   catch{console.warn('GEO Make dispatch not confirmed; not replayed');}
  }
 }finally{busy=false;}};
}

