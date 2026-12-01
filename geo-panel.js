// Invoked only by the authenticated, one-use Make dispatch. The bot token stays
// on the server; Make orchestrates the operation without a second credential.
import {geoView} from './geo-funnel.js';
const flow='6b0d7e7963744437a507da1a';
const strip=v=>String(v||'').replace(/<[^>]*>/g,'').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
const ok=r=>r?.ok===true||/message is not modified/i.test(r?.description||'');
export function geoPanelMessages(messages,{token,contactId,base,allReports=false}) {
 const origin=new URL(base).origin;
 return (Array.isArray(messages)?messages:[]).slice(0,100).filter(m=>{
  if(m.contact_id!==contactId||m.chain_id!==flow||m.direction!==2||!m.data?.photo||!Number.isSafeInteger(m.data?.message_id))return false;
  return (m.data.reply_markup?.inline_keyboard||[]).flat().some(b=>{
   try{const u=new URL(b.web_app?.url||b.url);return u.origin===origin&&(u.pathname===`/geo/${token}`||(allReports&&/^\/geo\/[a-zA-Z0-9_-]{10,128}$/.test(u.pathname)));}catch{return false;}
  });
 }).sort((a,b)=>b.data.message_id-a.data.message_id);
}
export function geoPanelKeyboard(view,source,base,token) {
 if(view.geoStep==='audit')return {inline_keyboard:[]};
 const native=(source.data.reply_markup?.inline_keyboard||[]).flat().filter(b=>b.callback_data).slice(0,3).map((b,i)=>({text:view['geoChoice'+(i+1)],callback_data:b.callback_data}));
 if(native.length!==3)throw Error('Native action buttons are unavailable');
 const forecast={text:'Розрахувати бюджет і звернення',url:`${base}/geo/${token}/material/forecast`};
 const chatgpt={text:'Переглянути умови ChatGPT Ads',url:`${base}/geo/${token}/material/chatgpt`};
 if(view.geoStep==='forecast')return {inline_keyboard:[[forecast],[native[1]],[native[2]]]};
 if(view.geoStep==='calc_open')return {inline_keyboard:[[forecast],[{...native[1],text:'Дізнатися про ChatGPT Ads'}],[{...native[2],text:'Розібрати мій GEO-звіт'}]]};
 if(view.geoStep==='chatgpt')return {inline_keyboard:[[chatgpt],[native[1]],[forecast]]};
 if(view.geoStep==='chatgpt_info')return {inline_keyboard:[[chatgpt],[native[0]],[forecast]]};
 if(view.geoStep==='offer')return {inline_keyboard:[[native[0]],[native[2]],[forecast],[chatgpt],[native[1]]]};
 if(['accepted','request_ok','closed'].includes(view.geoStep))return {inline_keyboard:[]};
 return {inline_keyboard:native.map(b=>[b])};
}
export function createGeoPanelRelay({dispatch,store,reportStore,send,base,clock=Date.now}) {
 let identity;
 return async({dispatch_id,capability,messages})=>{
  const item=await dispatch.find(dispatch_id,capability);
  if(!item||item.status!=='claimed'||!['panel','progress'].includes(item.payload.kind))return {ok:false};
  let session=await store.get(item.token,item.subject);
  if(!session||session.revision!==item.revision)return {ok:false,stale:true};
  if(item.payload.kind==='progress'&&session.state.stage!=='audit')return {ok:false,stale:true};
  if(!identity){const r=await send('getMe',{});if(r?.ok&&String(r.result?.username).toLowerCase()==='topmarketingsbot')identity=r.result;}
  if(!identity){await dispatch.mark(item.id,'needs_review');return {ok:false,reason:'bot_identity_not_verified'};}
  const ownRecords=geoPanelMessages(messages,{token:item.token,contactId:session.state.sendpulseContactId,base});
  const records=session.state.stage==='audit'?geoPanelMessages(messages,{token:item.token,contactId:session.state.sendpulseContactId,base,allReports:true}):ownRecords;
  const job=await store.job(item.token),report=await reportStore.get(item.token);
  if(!report)return {ok:false};
  const view=geoView(session,report,job,base,item.token,'bot');
  const prefix=strip(view.geoCaption).slice(0,24);
  const current=ownRecords.find(m=>{
   if(item.payload.requestedAt&&new Date(m.created_at).getTime()<item.payload.requestedAt-1500)return false;
   return session.state.stage==='audit'?/^(?:⏳|📄 Перевірку)/u.test(strip(m.data.caption)):strip(m.data.caption).startsWith(prefix);
  });
  const cleared=new Set(session.state.clearedPanelIds||[]);
  for(const m of records){
   const id=m.data.message_id;if(id===current?.data.message_id||cleared.has(id))continue;
   session=await store.get(item.token,item.subject);if(session.revision!==item.revision)return {ok:false,stale:true};
   if(ok(await send('editMessageReplyMarkup',{chat_id:session.state.telegramChatId,message_id:id,reply_markup:{inline_keyboard:[]}})))cleared.add(id);
  }
  if(!current){
   await store.db.query(`UPDATE geo_funnel_sessions SET state=state || $4::jsonb WHERE token=$1 AND subject=$2 AND revision=$3`,[item.token,item.subject,item.revision,JSON.stringify({clearedPanelIds:[...cleared].slice(-100)})]);
   await dispatch.retryPanel(item);
   return {ok:false,retryable:true};
  }
  session=await store.get(item.token,item.subject);if(session.revision!==item.revision)return {ok:false,stale:true};
  const reply_markup=geoPanelKeyboard(view,current,base,item.token);
  const result=await send('editMessageCaption',{chat_id:session.state.telegramChatId,message_id:current.data.message_id,caption:view.geoCaption,parse_mode:'HTML',reply_markup});
  if(!ok(result)){await dispatch.retryPanel(item);return {ok:false,retryable:true};}
  if(session.state.stage==='audit')await send('sendChatAction',{chat_id:session.state.telegramChatId,action:'typing'});
  await store.db.query(`UPDATE geo_funnel_sessions SET state=state || $4::jsonb WHERE token=$1 AND subject=$2 AND revision=$3`,[item.token,item.subject,item.revision,JSON.stringify({clearedPanelIds:[...cleared].slice(-100),telegramPanelId:current.data.message_id,telegramPanelRevision:item.revision,panelSyncedAt:clock()})]);
  await dispatch.mark(item.id,'delivered');
  return {ok:true,messageId:current.data.message_id,buttons:reply_markup.inline_keyboard.length};
 };
}
export function createGeoAuditSender({dispatch,store,send,ensurePdf,base}){
 return async({dispatch_id,capability})=>{
  const item=await dispatch.find(dispatch_id,capability);
  if(!item||item.status!=='claimed'||item.kind!=='result')return {ok:false};
  const session=await store.get(item.token,item.subject),job=await store.job(item.token);
  if(!session||session.revision!==item.revision||session.state.stage!=='audit'||session.state.pdfDelivered||job?.status!=='ready')return {ok:false};
  const identity=await send('getMe',{});
  if(!identity?.ok||String(identity.result?.username).toLowerCase()!=='topmarketingsbot'){await dispatch.mark(item.id,'needs_review');return {ok:false,reason:'bot_identity_not_verified'};}
  try{await ensurePdf(item.token);}catch{await dispatch.mark(item.id,'needs_review');return {ok:false,reason:'pdf_not_ready'};}
  const locked=await store.db.query(`UPDATE geo_dispatch SET status='pdf_sending',updated_at=NOW() WHERE id=$1 AND status='claimed' RETURNING id`,[item.id]);
  if(!locked.rows.length)return {ok:false};
  try{
   const result=await send('sendDocument',{chat_id:session.state.telegramChatId,document:`${base}/geo/${item.token}/audit.pdf`,caption:`📄 Поглиблений AI-аналіз послуги «${String(job.data.service).slice(0,150)}».\n\nУ PDF — результати чотирьох AI-систем, конкуренти, повнота перевірки та пріоритетні дії.`,reply_markup:{inline_keyboard:[]}});
   if(!result?.ok||!Number.isSafeInteger(result.result?.message_id)){await dispatch.mark(item.id,'needs_review');return {ok:false,reason:'pdf_delivery_not_confirmed'};}
   return await dispatch.pdfReceipt(dispatch_id,capability,{success:true,messageId:result.result.message_id});
  }catch{await dispatch.mark(item.id,'needs_review');return {ok:false,reason:'pdf_delivery_not_confirmed'};}
 };
}
