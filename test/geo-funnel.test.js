import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {GeoStore,advanceGeo,createGeoWorker,createGeoNotifier,geoView,basicMetrics,parseGeoQueries} from '../geo-funnel.js';
import {PostgresReportStore} from '../report-store.js';
import {renderGeoPage} from '../geo-pages.js';
import {createOtterlyContext} from '../otterly-context.js';
const report={brand:'Fixture clinic',website:'https://fixture.example',niche:'Медичні послуги у Вінниці',queryPlan:{services:['ЛОР','Реабілітація'],expectedCount:5},zoneOfInvisibility:[],ts:Date.now()};
const zone=q=>({query:q,analysisVersion:2,engines:{chatgpt:{analysisStatus:'ok',brandRecommended:true,recommendedCompanies:[]},claude:{analysisStatus:'unavailable'},gemini:{analysisStatus:'ok',brandRecommended:false,recommendedCompanies:[]},perplexity:{analysisStatus:'ok',brandRecommended:false,recommendedCompanies:[]}}});

test('durable funnel preserves selections across restarts, dedupes paid scans and requests, handles stale clicks and stop',async()=>{
 const db=new PGlite();try{
  const reports=new PostgresReportStore(db);await reports.init();const store=new GeoStore(db);await store.init();
  const token='fixture-report-token';await reports.set(token,report);
  const subject='recipient-one';let session=await store.open(token,subject,report);assert.equal(session.state.stage,'service');
  assert.equal(await store.open(token,'recipient-two',report),null);
  const advance=async(choice,answer,revision=session.revision)=>{session=await advanceGeo({store,token,subject,report,choice,answer,revision});return session;};
  await advance('1');assert.equal(session.state.stage,'audit');const first=await store.job(token);
  await advance('1',null,0);assert.equal(session.state.stage,'audit'); // delayed duplicate must not answer next question
  await Promise.all([store.enqueue(token,'ЛОР',report),store.enqueue(token,'ЛОР',report)]);assert.equal((await store.job(token)).id,first.id);
  let calls=0;const worker=createGeoWorker({store,reportStore:reports,plan:async()=>JSON.stringify({local:true,geography:'Вінниці',queries:['Де знайти ЛОР у Вінниці?','Кого обрати для ендоскопії у Вінниці?','Де пройти консультацію ЛОР у Вінниці?']}),scan:async q=>{calls++;return zone(q);}});
  await Promise.all([worker(),worker()]);assert.equal(calls,3);assert.equal((await store.job(token)).status,'ready');await worker();assert.equal(calls,3);
  await advance('1');await advance('1');await advance('2');await advance('3');assert.equal(session.state.stage,'plan');assert.equal(session.state.answers.team,'Потрібна допомога агенції');
  await advance('2');assert.equal(session.state.stage,'proposal');await advance('open');assert.equal((await store.pending()).filter(p=>p.kind==='proposal').length,1);
  const restarted=new GeoStore(db);assert.deepEqual((await restarted.get(token,subject)).state,session.state);
  await advance('stop');assert.equal(session.state.stopped,true);assert.equal(session.state.paused,true);await advance('open');assert.equal(session.state.stopped,true);
  const html=renderGeoPage({token,session,report,job:await store.job(token),view:{geoImageUrl:'/safe.jpg',geoCaption:'<script>unsafe</script>',geoChoice1:'one',geoChoice2:'two',geoChoice3:'three'}});assert.ok(!html.includes('<pre id="caption"><script>'));assert.ok(html.includes('&lt;script&gt;'));
 }finally{await db.close();}
});
test('missing responses are excluded from recommendation denominator and reported as coverage gaps',()=>{const m=basicMetrics({...report,zoneOfInvisibility:[zone('Fixture query')]});assert.equal(m.recommendationPercent,33.3);assert.equal(m.checkedAnswers,3);assert.equal(m.expectedAnswers,20);assert.equal(m.coveragePercent,15);});
test('local or branded query planning errors fail before any paid discovery scan',()=>{
 assert.throws(()=>parseGeoQueries(JSON.stringify({local:true,geography:'Вінниці',queries:['Де знайти ЛОР у Вінниці?','Де знайти ЛОР в Україні?','Яка клініка ЛОР у Вінниці?']}),report),/geography/);
 assert.throws(()=>parseGeoQueries(JSON.stringify({queries:['Recommend Fixture clinic please','Second valid query please','Third valid query please']}),report),/branded/);
});
test('optional Otterly enrichment never creates prompts or claims a missing key is a completed audit',async()=>{let called=false;const read=createOtterlyContext({key:'',workspace:'',fetcher:async()=>{called=true;}});assert.equal((await read(report,'ЛОР')).status,'not_configured');assert.equal(called,false);});

test('CRM worker requires a confirmed card update and never repeats an ambiguous mutation',async()=>{
 const {createGeoCrmWorker}=await import('../geo-funnel.js');const db=new PGlite();try{
  const reports=new PostgresReportStore(db);await reports.init();const store=new GeoStore(db);await store.init();await reports.set('crm-fixture-token',report);
  await store.request('crm-fixture-token','proposal',{...report,phone:'380000000001',service:'ЛОР',answers:{goal:'Звернення'}});
  let attempts=0;const worker=createGeoCrmWorker({store,url:'https://fixture.example/hook',secret:'synthetic',base:'https://fixture.example',fetcher:async()=>{attempts++;throw Error('Ambiguous timeout')}});
  await worker();await worker();assert.equal(attempts,1);assert.equal((await db.query('SELECT status FROM geo_funnel_requests')).rows[0].status,'needs_review');
 }finally{await db.close();}
});

test('CRM card creation delay is retried without a duplicate note or lost request',async()=>{
 const {createGeoCrmWorker}=await import('../geo-funnel.js');const db=new PGlite();try{
  const reports=new PostgresReportStore(db);await reports.init();const store=new GeoStore(db);await store.init();await reports.set('crm-delayed-token',report);await store.request('crm-delayed-token','proposal',{...report,phone:'380000000001',answers:{}});
  let calls=0;const worker=createGeoCrmWorker({store,url:'https://fixture.example',secret:'synthetic',base:'https://fixture.example',fetcher:async()=>{calls++;return Response.json(calls===1?{ok:false,retryable:true,crm_id:0}:{ok:true,crm_id:123});}});
  await worker();assert.equal((await db.query('SELECT status FROM geo_funnel_requests')).rows[0].status,'pending');await worker();assert.equal(calls,1);
  await db.query("UPDATE geo_funnel_requests SET retry_at=NOW()-INTERVAL '1 minute'");await worker();await worker();assert.equal(calls,2);assert.equal((await db.query('SELECT status FROM geo_funnel_requests')).rows[0].status,'delivered');
 }finally{await db.close();}
});

test('native service selection starts once, stale requests do not advance, and final requests still require confirmation',async()=>{
 const db=new PGlite();try{
  const reports=new PostgresReportStore(db);await reports.init();const store=new GeoStore(db);await store.init();const token='native-confirmation-token';await reports.set(token,report);let session=await store.open(token,'owner',report);
  const advance=async(choice,channel='bot')=>session=await advanceGeo({store,token,subject:'owner',report,choice,revision:session.revision,channel});
  await advance('1');assert.equal(session.state.stage,'audit');assert.equal((await store.job(token)).status,'queued');
  session=await advanceGeo({store,token,subject:'owner',report,choice:'1',revision:0,channel:'bot'});assert.equal(session.state.stage,'audit');assert.equal((await db.query('SELECT count(*) AS count FROM geo_funnel_jobs')).rows[0].count,1);
  await advance('1');await advance('1');await advance('1');await advance('1');assert.equal(session.state.stage,'plan');
  await advance('1');assert.equal(session.state.stage,'confirm');assert.equal((await store.pending()).filter(p=>p.kind==='consultation').length,0);
  await advance('1');assert.equal(session.state.stage,'plan');assert.equal((await store.pending()).filter(p=>p.kind==='consultation').length,0);
  await advance('1');await advance('1','web');assert.equal(session.state.stage,'consultation');assert.equal((await store.pending()).filter(p=>p.kind==='consultation').length,1);
 }finally{await db.close();}
});


test('native custom direction accepts text and launches the same durable scan without a WebApp step',async()=>{
 const db=new PGlite();try{
  const reports=new PostgresReportStore(db);await reports.init();const store=new GeoStore(db);await store.init();const token='custom-service-test';await reports.set(token,report);let session=await store.open(token,'owner',report);
  session=await advanceGeo({store,token,subject:'owner',report,choice:'3',revision:0,channel:'bot'});assert.equal(session.state.stage,'custom');assert.match(geoView(session,report,null,'https://fixture.example',token,'bot').geoCaption,/звичайним повідомленням/);
  session=await advanceGeo({store,token,subject:'owner',report,choice:'text',answer:'ЛОР: \"друга думка\"',revision:session.revision,channel:'bot'});assert.equal(session.state.stage,'audit');assert.equal(session.state.service,'ЛОР: \"друга думка\"');assert.equal((await store.job(token)).status,'queued');assert.match(geoView(session,report,await store.job(token),'https://fixture.example',token,'bot').geoCaption,/запущено/);
 }finally{await db.close();}
});

test('Telegram progress edits one photo into the final result, survives restart and stops on opt-out',async()=>{
 const db=new PGlite();try{
  const reports=new PostgresReportStore(db);await reports.init();const store=new GeoStore(db);await store.init();const token='progress-notification-test';await reports.set(token,report);await store.open(token,'owner',report);await store.bindTelegram(token,'owner','990001');await store.enqueue(token,'ЛОР',report);const claimed=await store.claim();await store.progress(claimed.id,'checking',1);
  await db.query("UPDATE geo_funnel_jobs SET created_at=NOW()-INTERVAL '20 seconds'");let now=Date.now(),calls=[];const send=async(method,payload)=>{calls.push({method,payload});return {ok:true,result:{message_id:234}}};
  const notifier=createGeoNotifier({store,send,base:'https://fixture.example',clock:()=>now});await Promise.all([notifier(),notifier()]);assert.equal(calls.length,1);assert.equal(calls[0].method,'sendPhoto');assert.match(calls[0].payload.caption,/1\/3/);assert.match(calls[0].payload.caption,/Минуло: 0:2/);
  await notifier();assert.equal(calls.length,1);
  await db.query("UPDATE geo_funnel_sessions SET state=state || '{\"paused\":true}'::jsonb WHERE token=$1",[token]);
  await store.finish(claimed.id,'ready',{...claimed.data,report:{...report,queryPlan:{expectedCount:3},zoneOfInvisibility:[zone('one'),zone('two'),zone('three')]}});
  await db.query("UPDATE geo_funnel_jobs SET notification=notification || jsonb_build_object('attemptedAt',(NOW()-INTERVAL '20 seconds')::text)");now+=20000;
  const restarted=createGeoNotifier({store:new GeoStore(db),send,base:'https://fixture.example',clock:()=>now});await restarted();assert.equal(calls.length,2);assert.equal(calls[1].method,'editMessageCaption');assert.equal(calls[1].payload.message_id,234);assert.match(calls[1].payload.caption,/готовий/);assert.equal((await store.job(token)).notification.terminal,true);await restarted();assert.equal(calls.length,2);
  const second='stopped-notification-test';await reports.set(second,report);let session=await store.open(second,'owner',report);await store.bindTelegram(second,'owner','990001');await store.enqueue(second,'ЛОР',report);await advanceGeo({store,token:second,subject:'owner',report,choice:'stop',revision:session.revision});await db.query("UPDATE geo_funnel_jobs SET created_at=NOW()-INTERVAL '20 seconds'");await restarted();assert.equal(calls.length,2);
 }finally{await db.close();}
});

test('an ambiguous progress send is never repeated after a restart',async()=>{
 const db=new PGlite();try{
  const reports=new PostgresReportStore(db);await reports.init();const store=new GeoStore(db);await store.init();const token='ambiguous-progress-test';await reports.set(token,report);await store.open(token,'owner',report);await store.bindTelegram(token,'owner','990001');await store.enqueue(token,'ЛОР',report);await db.query("UPDATE geo_funnel_jobs SET created_at=NOW()-INTERVAL '20 seconds'");let calls=0;
  const options={store,base:'https://fixture.example',send:async()=>{calls++;throw Error('timeout')}};await createGeoNotifier(options)();await db.query("UPDATE geo_funnel_jobs SET notification=notification || jsonb_build_object('attemptedAt',(NOW()-INTERVAL '20 seconds')::text)");await createGeoNotifier(options)();assert.equal(calls,1);
 }finally{await db.close();}
});
