// Invoked only by the authenticated, one-use Make dispatch. The bot token stays
// on the server; Make orchestrates the operation without a second credential.
import {geoView} from './geo-funnel.js';
import {geoOfferResources,chatgptPresentationCaption} from './geo-offers.js';
import {legacyGeoFlow,nativeGeoFlow,nativeGeoBlocks} from './geo-native.js';
const nativeBlocks=new Set(Object.values(nativeGeoBlocks));
const strip=v=>String(v||'').replace(/<[^>]*>/g,'').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
const ok=r=>r?.ok===true||/message is not modified/i.test(r?.description||'');
export function geoPanelMessages(messages,{token,contactId,base,allReports=false,knownMessageIds=[],requestedAt}) {
 const origin=new URL(base).origin;
 return (Array.isArray(messages)?messages:[]).slice(0,100).filter(m=>{
  if(m.contact_id!==contactId||![legacyGeoFlow,nativeGeoFlow].includes(m.chain_id)||m.direction!==2||!m.data?.photo||!Number.isSafeInteger(m.data?.message_id))return false;
  if(knownMessageIds.includes(m.data.message_id))return true;
  // Make has already verified this contact's scan_token before claiming the
  // event. New native cards intentionally have no permanent report/stop row.
  if(m.chain_id===nativeGeoFlow&&nativeBlocks.has(m.block_id))return allReports||Number.isFinite(requestedAt)&&new Date(m.created_at).getTime()>=requestedAt-1500;
  return (m.data.reply_markup?.inline_keyboard||[]).flat().some(b=>{
   try{const u=new URL(b.web_app?.url||b.url);return u.origin===origin&&(u.pathname===`/geo/${token}`||(allReports&&/^\/geo\/[a-zA-Z0-9_-]{10,128}$/.test(u.pathname)));}catch{return false;}
  });
 }).sort((a,b)=>b.data.message_id-a.data.message_id);
}
export function geoPanelKeyboard(view,source,base,token) {
 if(view.geoStep==='audit')return {inline_keyboard:[]};
 const callbacks=(source.data.reply_markup?.inline_keyboard||[]).flat().filter(b=>b.callback_data);
 if(view.geoFlowVersion===5)return {inline_keyboard:(view.geoActions||[]).map(a=>{
  if(a.url)return [{text:a.text,url:a.url}];
  const button=callbacks.find(b=>b.text===a.text||b.text===view['geoChoice'+a.choice])||callbacks[a.choice-1];
  if(!button?.callback_data)throw Error('Native action button is unavailable');
  return [{text:a.text,callback_data:button.callback_data}];
 })};
 const native=callbacks.slice(0,3).map((b,i)=>({text:view['geoChoice'+(i+1)],callback_data:b.callback_data}));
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
 const typing=createGeoTypingPulse({store,send,clock});
 const presentation=createGeoPresentationSender({store,send,clock});
 return async({dispatch_id,capability,messages})=>{
  const item=await dispatch.find(dispatch_id,capability);
  if(!item||item.status!=='claimed'||!['panel','progress'].includes(item.payload.kind))return {ok:false};
  let session=await store.get(item.token,item.subject);
  if(!session||session.revision!==item.revision)return {ok:false,stale:true};
  if(item.payload.kind==='progress'&&session.state.stage!=='audit')return {ok:false,stale:true};
  if(!identity){const r=await send('getMe',{});if(r?.ok&&String(r.result?.username).toLowerCase()==='topmarketingsbot')identity=r.result;}
  if(!identity){await dispatch.mark(item.id,'needs_review');return {ok:false,reason:'bot_identity_not_verified'};}
  const knownMessageIds=[session.state.telegramPanelId,...(session.state.clearedPanelIds||[])].filter(Number.isSafeInteger);
  const ownRecords=geoPanelMessages(messages,{token:item.token,contactId:session.state.sendpulseContactId,base,knownMessageIds,requestedAt:item.payload.requestedAt});
  const records=geoPanelMessages(messages,{token:item.token,contactId:session.state.sendpulseContactId,base,allReports:true,knownMessageIds});
  const job=await store.job(item.token),report=await reportStore.get(item.token);
  if(!report)return {ok:false};
  const view=geoView(session,report,job,base,item.token,'bot');
  const prefix=strip(view.geoCaption).slice(0,24);
  const current=ownRecords.find(m=>{
   if(m.chain_id===nativeGeoFlow&&m.block_id!==nativeGeoBlocks[view.geoStep])return false;
   if(item.payload.requestedAt&&new Date(m.created_at).getTime()<item.payload.requestedAt-1500)return false;
   return session.state.stage==='audit'?/^(?:⏳|📄 Перевірку)/u.test(strip(m.data.caption)):strip(m.data.caption).startsWith(prefix);
  });
  const previous=await store.db.query(`SELECT state->'clearedPanelIds' AS ids FROM geo_funnel_sessions WHERE subject=$1 ORDER BY updated_at DESC LIMIT 20`,[item.subject]);
  const cleared=new Set([...(session.state.clearedPanelIds||[]),...previous.rows.flatMap(r=>Array.isArray(r.ids)?r.ids:[])]);
  const clearedIds=()=>[...cleared].filter(Number.isSafeInteger).sort((a,b)=>a-b).slice(-100);
  // A long QA history must not delay the live typing signal. The native audit
  // card already has no choices; begin its bounded pulse before older cleanup.
  if(current?.chain_id===nativeGeoFlow&&session.state.stage==='audit')await typing.start({token:item.token,subject:item.subject,chatId:session.state.telegramChatId,revision:item.revision});
  // Do not remove the user's current question while the next native card is
  // still missing. The audit itself locks previous choices immediately.
  const clearPrevious=!!current||session.state.stage==='audit';
  for(const m of records){
   if(!clearPrevious)break;
   const id=m.data.message_id;if(id===current?.data.message_id||cleared.has(id))continue;
   if(!(m.data.reply_markup?.inline_keyboard||[]).flat().length){cleared.add(id);continue;}
   session=await store.get(item.token,item.subject);if(session.revision!==item.revision)return {ok:false,stale:true};
   if(ok(await send('editMessageReplyMarkup',{chat_id:session.state.telegramChatId,message_id:id,reply_markup:{inline_keyboard:[]}})))cleared.add(id);
  }
  // Keep successful cleanup even if Telegram rejects the following caption.
  // Otherwise each retry would erase the same old keyboards and hit rate limits.
  await store.db.query(`UPDATE geo_funnel_sessions SET state=state || $4::jsonb WHERE token=$1 AND subject=$2 AND revision=$3`,[item.token,item.subject,item.revision,JSON.stringify({clearedPanelIds:clearedIds()})]);
  if(!current){
   await dispatch.retryPanel(item);
   return {ok:false,retryable:true,reason:'native_card_not_visible'};
  }
  session=await store.get(item.token,item.subject);if(session.revision!==item.revision)return {ok:false,stale:true};
  const reply_markup=geoPanelKeyboard(view,current,base,item.token);
  // v6 renders the intended keyboard natively. Do not replace it after delivery;
  // only progress captions change while the zero-button audit panel is active.
  if(current.chain_id!==nativeGeoFlow||session.state.stage==='audit'&&item.payload.kind==='progress'){
   const result=await send('editMessageCaption',{chat_id:session.state.telegramChatId,message_id:current.data.message_id,caption:view.geoCaption,parse_mode:'HTML',reply_markup});
   if(!ok(result)){await dispatch.retryPanel(item);return {ok:false,retryable:true,reason:'caption_not_updated'};}
  }
  if(session.state.stage==='audit')await typing.start({token:item.token,subject:item.subject,chatId:session.state.telegramChatId,revision:item.revision});
  await store.db.query(`UPDATE geo_funnel_sessions SET state=state || $4::jsonb WHERE token=$1 AND subject=$2 AND revision=$3`,[item.token,item.subject,item.revision,JSON.stringify({clearedPanelIds:clearedIds(),telegramPanelId:current.data.message_id,telegramPanelRevision:item.revision,panelSyncedAt:clock()})]);
  await dispatch.mark(item.id,'delivered');
  const deck=session.state.stage==='chatgpt'?await presentation({token:item.token,subject:item.subject,revision:item.revision}):null;
  return {ok:true,messageId:current.data.message_id,buttons:reply_markup.inline_keyboard.length,...(deck?{presentation:deck}:{} )};
 };
}
// Called only after the verified Make panel relay. Claim before sending so an
// ambiguous Telegram acknowledgement can never duplicate the presentation.
export function createGeoPresentationSender({store,send,clock=Date.now}){
 return async({token,subject,revision})=>{
  const session=await store.get(token,subject);
  if(!session||session.revision!==revision||session.state.stage!=='chatgpt'||session.state.stopped||session.state.paused||session.state.managerRequested)return {status:'suppressed'};
  const previous=await store.db.query(`SELECT token FROM geo_funnel_sessions WHERE subject=$1 AND state ? 'chatgptPresentationAttemptedAt' LIMIT 1`,[subject]);
  if(previous.rows.length)return {status:'already_attempted'};
  const claimed=await store.db.query(`UPDATE geo_funnel_sessions SET state=state || $4::jsonb WHERE token=$1 AND subject=$2 AND revision=$3 AND NOT state ? 'chatgptPresentationAttemptedAt' RETURNING token`,[token,subject,revision,JSON.stringify({chatgptPresentationAttemptedAt:clock()})]);
  if(!claimed.rows.length)return {status:'already_attempted'};
  let delivery;
  try{const r=await send('sendDocument',{chat_id:session.state.telegramChatId,document:geoOfferResources['chatgpt-pdf'],caption:chatgptPresentationCaption});
   delivery=r?.ok&&Number.isSafeInteger(r.result?.message_id)?{chatgptPresentationStatus:'delivered',chatgptPresentationMessageId:r.result.message_id}:{chatgptPresentationStatus:'needs_review'};
  }catch{delivery={chatgptPresentationStatus:'needs_review'};}
  await store.db.query(`UPDATE geo_funnel_sessions SET state=state || $3::jsonb WHERE token=$1 AND subject=$2`,[token,subject,JSON.stringify(delivery)]);
  return {status:delivery.chatgptPresentationStatus};
 };
}
// Telegram clears the typing state after ~5 seconds. Make authorizes this short
// pulse once per real progress event; no four-second Make polling is needed.
export function createGeoTypingPulse({store,send,clock=Date.now,schedule=setTimeout,cancel=clearTimeout}){
 const active=new Map();
 const stop=key=>{const old=active.get(key);if(old?.timer)cancel(old.timer);active.delete(key);};
 const tick=async(key,pulse)=>{
  if(active.get(key)!==pulse)return;
  try{
   const session=await store.get(pulse.token,pulse.subject);
   if(clock()>=pulse.until||session?.revision!==pulse.revision||session?.state.stage!=='audit'||session.state.pdfDelivered||session.state.telegramChatId!==pulse.chatId){stop(key);return;}
   const r=await send('sendChatAction',{chat_id:pulse.chatId,action:'typing'});
   if(r?.ok!==true){stop(key);return;}
   pulse.timer=schedule(()=>{void tick(key,pulse);},4000);pulse.timer?.unref?.();
  }catch{stop(key);}
 };
 return {async start(context){const key=context.token+'\0'+context.subject,old=active.get(key);if(old&&old.revision===context.revision){old.until=clock()+40000;return;}stop(key);const pulse={...context,until:clock()+40000};active.set(key,pulse);await tick(key,pulse);},stop:context=>stop(context.token+'\0'+context.subject)};
}
export function createGeoAuditSender({dispatch,store,send,ensurePdf,base}){
 return async({dispatch_id,capability,mode})=>{
  const item=await dispatch.find(dispatch_id,capability);
  if(!item||item.status!=='claimed'||item.kind!=='result')return {ok:false};
  const session=await store.get(item.token,item.subject),job=await store.job(item.token);
  if(!session||session.revision!==item.revision||session.state.stage!=='audit'||session.state.pdfDelivered||job?.status!=='ready')return {ok:false};
  if(mode==='sendpulse'){
   if(!/^[a-f0-9]{24}$/.test(session.state.sendpulseContactId||''))return {ok:false,reason:'contact_not_verified'};
   try{await ensurePdf(item.token);}catch{await dispatch.mark(item.id,'needs_review');return {ok:false,reason:'pdf_not_ready'};}
   const locked=await store.db.query("UPDATE geo_dispatch SET status='pdf_sending',updated_at=NOW() WHERE id=$1 AND status='claimed' RETURNING id",[item.id]);
   if(!locked.rows.length)return {ok:false};
   return {ok:true,sendBody:JSON.stringify({contact_id:session.state.sendpulseContactId,message:{type:'document',document:`${base}/geo/${item.token}/audit.pdf`,caption:`📄 Поглиблений AI-аналіз послуги «${String(job.data.service).slice(0,150)}».\n\nУ PDF — результати чотирьох AI-систем, конкуренти, повнота перевірки та пріоритетні дії.`,reply_markup:{inline_keyboard:[]}}})};
  }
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

