import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {GeoStore,advanceGeo,geoView} from '../geo-funnel.js';
import {PostgresReportStore} from '../report-store.js';
import {GeoDispatch} from '../geo-dispatch.js';
import {geoPanelKeyboard,geoPanelMessages,createGeoTypingPulse} from '../geo-panel.js';
import {geoOfferResources} from '../geo-offers.js';
const start=Date.parse('2026-12-01T10:00:00Z'),base='https://fixture.example';
const report={brand:'Fixture',website:base,queryPlan:{services:['Послуга A','Послуга B']},zoneOfInvisibility:[],ts:start};
const contact='6ab386e5289bd2c2e50e2e98';
async function fixture(){let now=start;const db=new PGlite(),reports=new PostgresReportStore(db);await reports.init();const store=new GeoStore(db,{version:4,clock:()=>now});await store.init();const token='short-synthetic-report';await reports.set(token,report);let session=await store.open(token,'owner',report);await store.bindTelegram(token,'owner','990001');const dispatch=new GeoDispatch(store,{clock:()=>now,base});await dispatch.init();return {db,store,token,dispatch,get session(){return session;},setNow:n=>{now=n;},refresh:async()=>session=await store.get(token,'owner'),go:async(choice,answer)=>session=await advanceGeo({store,token,subject:'owner',report,choice,answer,revision:session.revision})};}
test('two first actions, one topic question, one deduplicated manager request, no marketing after handoff',async()=>{
 const f=await fixture();try{
  let view=geoView(f.session,report,null,base,f.token,'bot');assert.equal(view.geoFlowVersion,5);assert.equal(view.geoActions.length,2);assert.match(view.geoCaption,/Як його читати/);
  await f.go('2');assert.equal(f.session.state.stage,'need');await f.go('2');assert.equal(f.session.state.stage,'request_ok');assert.equal(f.session.state.topic,'Ефективність маркетингу');
  assert.equal((await f.store.pending()).length,1);await f.go('1');await f.go('open');assert.equal((await f.store.pending()).length,1);
  f.setNow(start+600000);await f.dispatch.scan();assert.equal((await f.dispatch.pending()).length,0);
  view=geoView(f.session,report,null,base,f.token,'bot');assert.equal(view.geoActions.length,0);
 }finally{await f.db.close();}
 const g=await fixture();try{await g.go('2');await g.go('3');assert.equal(g.session.state.stage,'needfree');await g.go('text','Хочу знизити вартість цільової заявки');assert.equal(g.session.state.stage,'request_ok');assert.equal(g.session.state.answers.goal,'Хочу знизити вартість цільової заявки');assert.equal((await g.store.pending()).length,1);}finally{await g.db.close();}
});
test('silence dispatches only ChatGPT then forecast, stale reminders cannot win and late custom text keeps context',async()=>{
 const f=await fixture();try{
  await f.go('1');await f.go('3');
  f.setNow(start+5*60000);await f.dispatch.scan();let items=await f.dispatch.pending();const reminder=items.find(x=>x.payload.kind==='reminder');assert.ok(reminder);
  f.setNow(start+10*60000);assert.equal((await f.dispatch.claim(reminder.id,reminder.payload.capability,{contactId:contact,providerStatus:1,reportToken:f.token})).ok,false);await f.dispatch.scan();
  items=await f.dispatch.pending();const ads=items.find(x=>x.payload.stage==='chatgpt');assert.equal((await f.dispatch.claim(ads.id,ads.payload.capability,{contactId:contact,providerStatus:1,reportToken:f.token})).ok,true);
  await f.refresh();assert.equal(f.session.state.stage,'chatgpt');assert.equal(f.session.state.pendingInput,'custom');
  const v=geoView(f.session,report,null,base,f.token,'bot');assert.equal(v.geoActions.length,2);assert.match(v.geoActions[0].url,/material\/chatgpt$/);
  f.setNow(start+20*60000);await f.dispatch.scan();items=await f.dispatch.pending();const forecast=items.find(x=>x.payload.stage==='forecast');assert.equal((await f.dispatch.claim(forecast.id,forecast.payload.capability,{contactId:contact,providerStatus:1,reportToken:f.token})).ok,true);
  await f.refresh();assert.equal(f.session.state.stage,'forecast');const after=await f.dispatch.pending();f.setNow(start+60*60000);await f.dispatch.scan();assert.equal((await f.dispatch.pending()).length,after.length);
  await f.go('text','Стоматологія для дітей');assert.equal(f.session.state.stage,'audit');assert.equal((await f.store.job(f.token)).data.service,'Стоматологія для дітей');
 }finally{await f.db.close();}
});
test('old sessions upgrade on interaction without turning a stale button into a new request, opt-out remains paused',async()=>{
 const f=await fixture();try{
  const old={...f.session.state,flowVersion:4,stage:'tasks'};await f.store.save(f.token,'owner',f.session.revision,old);await f.refresh();await f.go('1');assert.equal(f.session.state.flowVersion,5);assert.equal(f.session.state.stage,'basic');assert.equal((await f.store.pending()).length,0);
  const stopped={...f.session.state,flowVersion:4,stopped:true,paused:true,stage:'closed'};await f.store.save(f.token,'owner',f.session.revision,stopped);await f.refresh();await f.go('open');assert.equal(f.session.state.stopped,true);assert.equal(f.session.state.stage,'closed');
 }finally{await f.db.close();}
});
test('short keyboards show exactly the intended actions and a hidden keyboard stays discoverable by its persisted id',()=>{
 const token='short-test-token',source={contact_id:contact,chain_id:'6b0d7e7963744437a507da1a',direction:2,data:{photo:'image.jpg',message_id:123,reply_markup:{inline_keyboard:[1,2,3].map(n=>[{text:String(n),callback_data:'action-'+n}])}}};
 assert.equal(geoPanelKeyboard({geoFlowVersion:5,geoStep:'basic',geoActions:[{text:'Послуга',choice:1},{text:'Обговорити',choice:2}]},source,base,token).inline_keyboard.length,2);
 assert.equal(geoPanelKeyboard({geoFlowVersion:5,geoStep:'offer',geoActions:[{text:'Аудит і стратегія',choice:1}]},source,base,token).inline_keyboard.length,1);
 const dedicated={data:{reply_markup:{inline_keyboard:[[{text:'Оцінити для мене',callback_data:'choice-2'}]]}}};
 assert.deepEqual(geoPanelKeyboard({geoFlowVersion:5,geoStep:'chatgpt',geoActions:[{text:'Деталі',url:base},{text:'Оцінити для мене',choice:2}]},dedicated,base,token).inline_keyboard[1],[{text:'Оцінити для мене',callback_data:'choice-2'}]);
 assert.deepEqual(geoPanelKeyboard({geoFlowVersion:5,geoStep:'request_ok',geoActions:[]},{data:{}},base,token),{inline_keyboard:[]});
 assert.deepEqual(geoPanelKeyboard({geoFlowVersion:5,geoStep:'audit'},source,base,token),{inline_keyboard:[]});
 assert.equal(geoPanelMessages([source],{token,contactId:contact,base}).length,0);
 assert.equal(geoPanelMessages([source],{token,contactId:contact,base,knownMessageIds:[123]}).length,1);
 assert.equal(geoPanelMessages([{...source,contact_id:'someone-else'}],{token,contactId:contact,base,knownMessageIds:[123]}).length,0);
});
test('forecast explicitly covers Google and Meta and ChatGPT uses the logo card and current service page',()=>{
 const session={state:{version:4,flowVersion:5,stage:'forecast',services:[],answers:{}},revision:1};
 let v=geoView(session,report,null,base,'short-test-token','bot');assert.match(v.geoCaption,/Google Ads, Meta Ads/);assert.match(v.geoCaption,/Facebook та Instagram/);assert.equal(v.geoActions.length,1);assert.equal(geoOfferResources.forecast,'https://services.topmarketing.com.ua/kpi-calculator/');
 session.state.stage='chatgpt';v=geoView(session,report,null,base,'short-test-token','bot');assert.match(v.geoImageUrl,/chatgpt-ads-v2\.jpg$/);assert.match(v.geoCaption,/Презентацію/);assert.equal(geoOfferResources.chatgpt,'https://topmarketing.com.ua/chatgpt-ads');
});
test('typing refreshes every four seconds only during the authenticated pending audit and stops after PDF',async()=>{
 let now=start,session={revision:7,state:{stage:'audit',telegramChatId:'990001',pdfDelivered:false}},calls=0,scheduled=[];
 const pulse=createGeoTypingPulse({clock:()=>now,store:{get:async()=>session},send:async(method,p)=>{assert.equal(method,'sendChatAction');assert.equal(p.action,'typing');calls++;return {ok:true};},schedule:(fn,ms)=>{assert.equal(ms,4000);scheduled.push(fn);return {unref(){}};},cancel:()=>{}});
 await pulse.start({token:'one',subject:'owner',chatId:'990001',revision:7});assert.equal(calls,1);
 now+=4000;scheduled.shift()();await new Promise(r=>setImmediate(r));assert.equal(calls,2);
 session={revision:8,state:{stage:'offer',telegramChatId:'990001',pdfDelivered:true}};scheduled.shift()();await new Promise(r=>setImmediate(r));assert.equal(calls,2);assert.equal(scheduled.length,0);
});
