import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {PostgresReportStore} from '../report-store.js';
import {GeoStore,advanceGeo,geoView} from '../geo-funnel.js';
import {initialGeoV4,dueGeoNotice,marketingAllowed} from '../geo-v4.js';
import {GeoDispatch,createGeoDispatchWorker} from '../geo-dispatch.js';
const start=Date.parse('2026-12-01T10:00:00Z');
const report={brand:'Fixture',website:'https://fixture.example',queryPlan:{services:['Послуга A','Послуга B']},zoneOfInvisibility:[],ts:start};
test('only started questions get a five-minute reminder; ChatGPT then forecast, no bursts or next-day carryover',()=>{
 const s=initialGeoV4(['A'],start);
 assert.equal(dueGeoNotice(s,start+179999),null);
 assert.equal(dueGeoNotice(s,start+300000),null);
 assert.deepEqual(dueGeoNotice({...s,stage:'custom'},start+300000),{kind:'reminder',stage:'custom'});
 s.reminded.push(0);assert.equal(dueGeoNotice(s,start+240000),null);
 assert.deepEqual(dueGeoNotice(s,start+600000),{kind:'offer',stage:'chatgpt'});
 assert.deepEqual(dueGeoNotice(s,start+60*60000),{kind:'offer',stage:'chatgpt'});
 assert.deepEqual(dueGeoNotice({...s,stage:'chatgpt',seen:['chatgpt']},start+600000),{kind:'offer',stage:'forecast'});
 assert.equal(dueGeoNotice({...s,stage:'forecast',seen:['chatgpt','forecast']},start+600000),null);
 assert.equal(dueGeoNotice(s,start+120*60000),null);
 assert.equal(marketingAllowed({...s,startedAt:'2026-12-01T18:58:00Z'},Date.parse('2026-12-01T19:01:00Z')),false);
 assert.equal(marketingAllowed({...s,startedAt:'2026-12-01T21:58:00Z'},Date.parse('2026-12-01T22:01:00Z')),false);
 for(const stage of ['audit','calc_open','calc_wait','accepted','request_ok','closed'])assert.equal(dueGeoNotice({...s,stage},start+600000),null);
 assert.equal(dueGeoNotice({...s,autoCount:10},start+600000),null);
});
test('custom text starts one paid job, all actions freeze while running, manager request needs no browser confirmation',async()=>{
 const db=new PGlite();try{
  const reports=new PostgresReportStore(db);await reports.init();const store=new GeoStore(db,{version:4,clock:()=>start});await store.init();const token='v4-custom-synthetic';await reports.set(token,report);
  let session=await store.open(token,'owner',report);
  const go=async(choice,answer)=>session=await advanceGeo({store,token,subject:'owner',report,choice,answer,revision:session.revision,channel:'bot'});
  assert.equal(session.state.stage,'basic');await go('1');await go('3');assert.equal(session.state.stage,'custom');
  await go('text','ЛОР <test>');assert.equal(session.state.stage,'audit');assert.equal((await store.job(token)).status,'queued');
  for(const choice of ['1','2','3','stop','text'])await go(choice,'інший напрям');
  assert.equal(session.state.stage,'audit');assert.equal(session.state.stopped,false);assert.equal((await db.query('SELECT count(*) AS n FROM geo_funnel_jobs')).rows[0].n,1);
  const view=geoView(session,report,await store.job(token),'https://fixture.example',token,'bot');assert.match(view.geoCaption,/ЛОР &lt;test&gt;/);assert.match(view.geoCaption,/інші кроки не запускаються/);
  const job=await store.claim();await store.finish(job.id,'failed',job.data);
  const dispatch=new GeoDispatch(store,{clock:()=>start+5000});await dispatch.init();await store.bindTelegram(token,'owner','990001');await dispatch.scan();
  const item=(await dispatch.pending())[0];assert.equal(item.kind,'result');
  const sent=await dispatch.claim(item.id,item.payload.capability,{contactId:'6ab386e5289bd2c2e50e2e98',providerStatus:1,reportToken:token});assert.equal(sent.ok,true);
  session=await store.get(token,'owner');assert.equal(session.state.stage,'offer');await go('1');assert.equal(session.state.stage,'request_ok');assert.equal(session.state.paused,true);
  assert.equal((await store.pending()).filter(r=>r.kind==='consultation').length,1);await go('open');assert.equal((await store.pending()).filter(r=>r.kind==='consultation').length,1);
 }finally{await db.close();}
});
test('durable Make dispatch dedupes, rejects forged and stale work, checks provider opt-out and never retries an ambiguous send',async()=>{
 const db=new PGlite();try{
  let now=start;const reports=new PostgresReportStore(db);await reports.init();const store=new GeoStore(db,{version:4,clock:()=>start});await store.init();const token='v4-dispatch-synthetic';await reports.set(token,report);await store.open(token,'owner',report);await store.bindTelegram(token,'owner','990001');
  const dispatch=new GeoDispatch(store,{clock:()=>now});await dispatch.init();now+=600000;await dispatch.scan();await dispatch.scan();assert.equal((await dispatch.pending()).length,1);
  const first=(await dispatch.pending())[0];assert.equal((await dispatch.prepare(first.id,'forged')).ok,false);
  let calls=0;const worker=createGeoDispatchWorker({dispatch,url:'https://make.example/hook',fetcher:async()=>{calls++;throw Error('timeout')}});await worker();await worker();assert.equal(calls,1);
  let session=await store.get(token,'owner');await advanceGeo({store,token,subject:'owner',report,choice:'2',revision:session.revision});
  assert.equal((await dispatch.claim(first.id,first.payload.capability,{contactId:'6ab386e5289bd2c2e50e2e98',providerStatus:1,reportToken:token})).ok,false);
  session=await store.get(token,'owner');await dispatch.queue(token,'owner',session,{kind:'reminder',stage:'need'});const item=(await dispatch.pending())[0];
  assert.equal((await dispatch.claim(item.id,item.payload.capability,{contactId:'6ab386e5289bd2c2e50e2e98',providerStatus:2,reportToken:token})).ok,false);
  assert.equal((await dispatch.find(item.id,item.payload.capability)).status,'suppressed');
 }finally{await db.close();}
});

