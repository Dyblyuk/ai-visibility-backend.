import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {GeoStore,advanceGeo} from '../geo-funnel.js';
import {PostgresReportStore} from '../report-store.js';
import {GeoDispatch} from '../geo-dispatch.js';
import {createGeoPanelRelay,createGeoAuditSender,geoPanelKeyboard} from '../geo-panel.js';
const base='https://reports.example.test',contact='6ab386e5289bd2c2e50e2e98',subject='synthetic-owner',token='synthetic-audit-panel';
const report={brand:'Synthetic clinic',website:'https://fixture.example',queryPlan:{services:['ЛОР'],expectedCount:3},zoneOfInvisibility:[],ts:Date.now()};
const native=(id,caption)=>({contact_id:contact,chain_id:'6b0d7e7963744437a507da1a',direction:2,data:{message_id:id,photo:'https://photo.example/image.jpg',caption,reply_markup:{inline_keyboard:[[{text:'one',callback_data:'one'}],[{text:'two',callback_data:'two'}],[{text:'three',callback_data:'three'}],[{text:'Мій звіт',web_app:{url:`${base}/geo/${token}`}}]]}}});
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
