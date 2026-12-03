import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {GeoStore,advanceGeo,geoView} from '../geo-funnel.js';
import {nativeGeoFlow,nativeGeoBlocks} from '../geo-native.js';
import {PostgresReportStore} from '../report-store.js';
import {GeoDispatch} from '../geo-dispatch.js';
import {createGeoPanelRelay,createGeoAuditSender,createGeoPresentationSender,geoPanelKeyboard,geoPanelMessages} from '../geo-panel.js';
const base='https://reports.example.test',contact='6ab386e5289bd2c2e50e2e98',subject='synthetic-owner',token='synthetic-audit-panel';
const report={brand:'Synthetic clinic',website:'https://fixture.example',queryPlan:{services:['ЛОР'],expectedCount:3},zoneOfInvisibility:[],ts:Date.now()};
const native=(id,caption)=>({contact_id:contact,chain_id:'6b0d7e7963744437a507da1a',direction:2,data:{message_id:id,photo:'https://photo.example/image.jpg',caption,reply_markup:{inline_keyboard:[[{text:'one',callback_data:'one'}],[{text:'two',callback_data:'two'}],[{text:'three',callback_data:'three'}],[{text:'Мій звіт',web_app:{url:`${base}/geo/${token}`}}]]}}});
test('v6 accepts only fresh known native blocks for the claimed contact without requiring a permanent URL button',()=>{
 const at=Date.now(),m={...native(222,'caption'),chain_id:nativeGeoFlow,block_id:nativeGeoBlocks.audit,created_at:new Date(at).toISOString(),data:{photo:'image',message_id:222}};
 const opts={token,contactId:contact,base,requestedAt:at};
 assert.equal(geoPanelMessages([m],opts).length,1);
 assert.equal(geoPanelMessages([{...m,contact_id:'foreign'}],opts).length,0);
 assert.equal(geoPanelMessages([{...m,block_id:'unrelated'}],opts).length,0);
 assert.equal(geoPanelMessages([{...m,created_at:new Date(at-60000).toISOString()}],opts).length,0);
 assert.equal(geoPanelMessages([m],{...opts,requestedAt:undefined}).length,0);
 assert.equal(geoPanelMessages([m],{...opts,requestedAt:undefined,knownMessageIds:[222]}).length,1);
});
test('v6 keeps the natively rendered keyboard and clears only previous GEO action cards',async()=>{
 const f=await fixture();try{
  const old=await f.store.get(token,subject);f.session=await f.store.save(token,subject,old.revision,{...old.state,flowVersion:5,stage:'basic',services:['A','B']});
  const now=Date.now(),{item}=await claim(f,{kind:'panel',requestedAt:now}),calls=[];
  const view=geoView(f.session,report,await f.store.job(token),base,token,'bot');
  const message={...native(30,view.geoCaption),chain_id:nativeGeoFlow,block_id:nativeGeoBlocks.basic,created_at:new Date(now).toISOString()};
  message.data.reply_markup.inline_keyboard=[[{text:view.geoChoice1,callback_data:'one'}],[{text:view.geoChoice2,callback_data:'two'}]];
  const relay=createGeoPanelRelay({dispatch:f.dispatch,store:f.store,reportStore:f.reports,base,send:async(method,payload)=>{calls.push({method,payload});return method==='getMe'?{ok:true,result:{username:'TopMarketingsbot'}}:{ok:true};}});
  const result=await relay({dispatch_id:item.id,capability:item.payload.capability,messages:[message,native(10,'old question')]});
  assert.equal(result.ok,true);assert.equal(result.buttons,2);
  assert.equal(calls.some(c=>c.method==='editMessageCaption'),false);
  assert.equal(calls.find(c=>c.method==='editMessageReplyMarkup').payload.message_id,10);
  assert.equal((await f.store.get(token,subject)).state.telegramPanelId,30);
 }finally{await f.db.close();}
});
async function fixture(){const db=new PGlite(),reports=new PostgresReportStore(db);await reports.init();await reports.set(token,report);const store=new GeoStore(db,{version:4});await store.init();let s=await store.open(token,subject,report);await store.bindTelegram(token,subject,'990001');s=await advanceGeo({store,token,subject,report,choice:'1',revision:s.revision});s=await advanceGeo({store,token,subject,report,choice:'1',revision:s.revision});const dispatch=new GeoDispatch(store,{base,panelEnabled:()=>true,pdfEnabled:()=>true});await dispatch.init();return {db,reports,store,dispatch,session:s};}
async function claim(f,notice){await f.dispatch.queue(token,subject,f.session,notice);const item=(await f.dispatch.pending())[0];const claimed=await f.dispatch.claim(item.id,item.payload.capability,{contactId:contact,providerStatus:1,reportToken:token});return {item,claimed};}
test('Make panel relay removes all current and old buttons while an audit runs, and never touches a different recipient',async()=>{
 const f=await fixture();try{
  const {item,claimed}=await claim(f,{kind:'panel'});assert.equal(claimed.deliveryType,'panel');
  const calls=[];const relay=createGeoPanelRelay({dispatch:f.dispatch,store:f.store,reportStore:f.reports,base,send:async(method,payload)=>{calls.push({method,payload});return method==='getMe'?{ok:true,result:{username:'TopMarketingsbot'}}:{ok:true};}});
  const current=native(20,'⏳ Ваш аналіз «ЛОР» готується.');const foreign={...native(99,'⏳ Ваш аналіз'),contact_id:'different-recipient'};
  const r=await relay({dispatch_id:item.id,capability:item.payload.capability,messages:[foreign,current,native(10,'Виберіть послугу')]});
  assert.equal(r.ok,true);assert.equal(r.buttons,0);
  assert.deepEqual(calls.find(x=>x.method==='editMessageReplyMarkup').payload.reply_markup,{inline_keyboard:[]});
  const edit=calls.find(x=>x.method==='editMessageCaption');assert.equal(edit.payload.message_id,20);assert.deepEqual(edit.payload.reply_markup,{inline_keyboard:[]});assert.match(edit.payload.caption,/2–3 хвилини/);
  assert.equal(calls.some(x=>x.payload.message_id===99),false);
  const before=await f.store.get(token,subject);const after=await advanceGeo({store:f.store,token,subject,report,choice:'stop',revision:before.revision});assert.equal(after.state.stage,'audit');assert.equal(after.revision,before.revision);
  assert.equal((await relay({dispatch_id:item.id,capability:item.payload.capability,messages:[current]})).ok,false);
 }finally{await f.db.close();}
});
test('ready audit stays locked until one confirmed PDF delivery; a lost acknowledgement never resends the file',async()=>{
 const f=await fixture();try{
  const job=await f.store.claim();await f.store.finish(job.id,'ready',{...job.data,report:{...report,isServiceAudit:true}});
  const {item,claimed}=await claim(f,{kind:'result'});assert.equal(claimed.deliveryType,'pdf');assert.equal((await f.store.get(token,subject)).state.stage,'audit');
  let rendered=false,sends=0;const sender=createGeoAuditSender({dispatch:f.dispatch,store:f.store,base,ensurePdf:async()=>{rendered=true;},send:async(method,payload)=>{if(method==='getMe')return {ok:true,result:{username:'TopMarketingsbot'}};assert.equal(rendered,true);assert.equal(method,'sendDocument');assert.match(payload.document,/audit\.pdf$/);assert.deepEqual(payload.reply_markup,{inline_keyboard:[]});sends++;return {ok:true,result:{message_id:444}};}});
  const result=await sender({dispatch_id:item.id,capability:item.payload.capability});assert.equal(result.ok,true);const s=await f.store.get(token,subject);assert.equal(s.state.stage,'offer');assert.equal(s.state.pdfDelivered,true);assert.equal(s.state.auditPdfMessageId,444);
  await sender({dispatch_id:item.id,capability:item.payload.capability});assert.equal(sends,1);
  assert.deepEqual((await f.store.notificationJobs()),[]);
 }finally{await f.db.close();}
 const g=await fixture();try{
  const job=await g.store.claim();await g.store.finish(job.id,'ready',{...job.data,report});const {item}=await claim(g,{kind:'result'});let sends=0;
  const sender=createGeoAuditSender({dispatch:g.dispatch,store:g.store,base,ensurePdf:async()=>{},send:async method=>{if(method==='getMe')return {ok:true,result:{username:'TopMarketingsbot'}};sends++;throw Error('ambiguous timeout');}});
  await sender({dispatch_id:item.id,capability:item.payload.capability});await sender({dispatch_id:item.id,capability:item.payload.capability});assert.equal(sends,1);assert.equal((await g.dispatch.find(item.id,item.payload.capability)).status,'needs_review');assert.equal((await g.store.get(token,subject)).state.stage,'audit');
 }finally{await g.db.close();}
});
test('forecast and ChatGPT offers have named direct buttons instead of a generic alternatives button',()=>{
 const source=native(1,'offer');
 const forecast=geoPanelKeyboard({geoStep:'forecast',geoChoice1:'Розрахувати бюджет і звернення',geoChoice2:'Дізнатися про ChatGPT Ads',geoChoice3:'Розібрати мій GEO-звіт'},source,base,token);
 assert.match(forecast.inline_keyboard[0][0].url,/\/material\/forecast$/);assert.equal(forecast.inline_keyboard.some(row=>row.some(b=>/Інші|можливості/i.test(b.text))),false);
 const ads=geoPanelKeyboard({geoStep:'chatgpt'},source,base,token);assert.match(ads.inline_keyboard[0][0].url,/\/material\/chatgpt$/);assert.match(ads.inline_keyboard.at(-1)[0].url,/\/material\/forecast$/);
});
test('SendPulse PDF preparation locks one send and unlocks the strategy only after its real message receipt',async()=>{
 const f=await fixture();try{
  const job=await f.store.claim();await f.store.finish(job.id,'ready',{...job.data,report});
  const {item}=await claim(f,{kind:'result'});
  const sender=createGeoAuditSender({dispatch:f.dispatch,store:f.store,base,ensurePdf:async()=>{},send:async()=>assert.fail('No direct Telegram send')});
  const args={dispatch_id:item.id,capability:item.payload.capability,mode:'sendpulse'};
  const prepared=await sender(args);assert.equal(prepared.ok,true);
  const body=JSON.parse(prepared.sendBody);assert.equal(body.contact_id,contact);assert.equal(body.message.type,'document');assert.match(body.message.document,/audit\.pdf$/);
  assert.equal((await f.store.get(token,subject)).state.stage,'audit');assert.equal((await sender(args)).ok,false);
  assert.equal((await f.dispatch.pdfReceipt(item.id,item.payload.capability,{success:true,messageId:555})).ok,true);
  assert.equal((await f.store.get(token,subject)).state.auditPdfMessageId,555);
 }finally{await f.db.close();}
});
test('a delayed service card does not erase the previous question before the new card exists',async()=>{
 const f=await fixture();try{
  const before=await f.store.get(token,subject);f.session=await f.store.save(token,subject,before.revision,{...before.state,stage:'service'});
  const {item}=await claim(f,{kind:'panel'}),calls=[];
  const relay=createGeoPanelRelay({dispatch:f.dispatch,store:f.store,reportStore:f.reports,base,send:async(method,payload)=>{calls.push({method,payload});return method==='getMe'?{ok:true,result:{username:'TopMarketingsbot'}}:{ok:true};}});
  const result=await relay({dispatch_id:item.id,capability:item.payload.capability,messages:[native(10,'📄 Ваш AI-звіт готовий.')]});
  assert.equal(result.retryable,true);assert.equal(calls.some(x=>x.method.startsWith('editMessage')),false);
 }finally{await f.db.close();}
});
test('the ChatGPT presentation is confirmed once and an ambiguous send is never replayed',async()=>{
 for(const confirmed of [true,false]){
  const f=await fixture();try{
   const old=await f.store.get(token,subject);const s=await f.store.save(token,subject,old.revision,{...old.state,stage:'chatgpt'});let sends=0;
   const sender=createGeoPresentationSender({store:f.store,send:async(method,payload)=>{sends++;assert.equal(method,'sendDocument');assert.match(payload.document,/ChatGPT_Ads_Pilot/);if(!confirmed)throw Error('lost acknowledgement');return {ok:true,result:{message_id:345}};}});
   assert.equal((await sender({token,subject,revision:s.revision})).status,confirmed?'delivered':'needs_review');
   assert.equal((await sender({token,subject,revision:s.revision})).status,'already_attempted');assert.equal(sends,1);
   const state=(await f.store.get(token,subject)).state;assert.equal(state.chatgptPresentationStatus,confirmed?'delivered':'needs_review');
  }finally{await f.db.close();}
 }
});
test('caption failure preserves keyboard cleanup so retry cannot repeat old edits',async()=>{
 const f=await fixture();try{
  const {item}=await claim(f,{kind:'panel'}),calls=[];
  const relay=createGeoPanelRelay({dispatch:f.dispatch,store:f.store,reportStore:f.reports,base,send:async(method,payload)=>{calls.push({method,payload});if(method==='getMe')return {ok:true,result:{username:'TopMarketingsbot'}};return method==='editMessageCaption'?{ok:false,description:'Too Many Requests'}:{ok:true};}});
  const current=native(20,'⏳ Ваш аналіз «ЛОР» готується.');
  assert.equal((await relay({dispatch_id:item.id,capability:item.payload.capability,messages:[current,native(10,'old')]})).retryable,true);
  assert.ok((await f.store.get(token,subject)).state.clearedPanelIds.includes(10));
  await f.dispatch.mark(item.id,'claimed');
  await relay({dispatch_id:item.id,capability:item.payload.capability,messages:[current,native(10,'old')]});
  assert.equal(calls.filter(c=>c.method==='editMessageReplyMarkup'&&c.payload.message_id===10).length,1);
 }finally{await f.db.close();}
});
test('native audit starts typing before cleanup and reuses successful cleanup from the same recipient',async()=>{
 const f=await fixture();try{
  await f.reports.set('older-report',report);
  await f.store.db.query('INSERT INTO geo_funnel_sessions(token,subject,state) VALUES ($1,$2,$3::jsonb)',['older-report',subject,JSON.stringify({version:4,stage:'closed',paused:true,clearedPanelIds:[11]})]);
  const {item}=await claim(f,{kind:'panel',requestedAt:Date.now()}),calls=[];
  const current={...native(20,'⏳ Ваш аналіз «ЛОР» готується.'),chain_id:nativeGeoFlow,block_id:nativeGeoBlocks.audit,created_at:new Date().toISOString(),data:{message_id:20,photo:'native.jpg',caption:'⏳ Ваш аналіз «ЛОР» готується.',reply_markup:{remove_keyboard:true}}};
  const relay=createGeoPanelRelay({dispatch:f.dispatch,store:f.store,reportStore:f.reports,base,send:async(method,payload)=>{calls.push({method,payload});return method==='getMe'?{ok:true,result:{username:'TopMarketingsbot'}}:{ok:true};}});
  const result=await relay({dispatch_id:item.id,capability:item.payload.capability,messages:[current,native(11,'already cleared'),native(10,'older question')]});
  assert.equal(result.ok,true);assert.equal(result.buttons,0);
  assert.equal(calls.some(c=>c.payload.message_id===11),false);
  assert.ok(calls.findIndex(c=>c.method==='sendChatAction')<calls.findIndex(c=>c.method==='editMessageReplyMarkup'));
  assert.equal(calls.some(c=>c.method==='editMessageCaption'),false);
 }finally{await f.db.close();}
});

