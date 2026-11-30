import test from 'node:test';import assert from 'node:assert/strict';import pg from 'pg';import {PGlite} from '@electric-sql/pglite';
const db=new PGlite();pg.Pool=class{query(s,v){return db.query(s,v)}end(){return db.close()}};
Object.assign(process.env,{REPORT_DATABASE_URL:'postgresql://synthetic-geo-fixture',SENDPULSE_TRACKING_SECRET:'synthetic-secret-for-geo-http',GEO_FUNNEL_ENABLED:'true',GEO_TEST_TELEGRAM_IDS:'990001',GEO_CRM_CONTEXT_WEBHOOK:'',CRM_LEAD_WEBHOOK_URL:'',LEAD_WEBHOOK_URL:'',TELEGRAM_BOT_TOKEN:'',RENDER_EXTERNAL_URL:'https://reports.example.test'});
const realFetch=globalThis.fetch;globalThis.fetch=(u,o)=>{if(!String(u).startsWith('http://127.0.0.1:'))throw Error('Unexpected external call');return realFetch(u,o)};
const {app}=await import('../server.js');app.locals.validateBusinessWebsite=async()=>({website:'https://fixture.example',brand:'Fixture'});
test('GEO HTTP requires the authenticated PDF recipient, persists plan, rejects cross-origin writes and forged subjects',async()=>{
 const server=app.listen(0);await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port;
 const post=async(path,body,secret=true,extra={})=>{const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...(secret?{'x-sendpulse-tracking-secret':process.env.SENDPULSE_TRACKING_SECRET}:{}),...extra},body:JSON.stringify(body)});return {status:r.status,data:await r.json().catch(()=>null)}};
 try{
  const saved=await post('/api/save-report',{brand:'Fixture',website:'fixture.example',queryPlan:{services:['SEO']},engines:[]});const token=saved.data.token;
  const who={token,chatId:'990001'};
  assert.equal((await post('/api/geo-funnel',who,false)).status,401);
  assert.equal((await post('/api/geo-funnel',who)).status,404);
  assert.equal((await fetch(base+'/geo/'+token)).status,404);
  const issued=await post('/api/sendpulse-report',{...who,phone:'+380000000001',deliveryMode:'once'});assert.equal(issued.data.conversionStatus,'test_ignored');
  assert.equal((await db.query('SELECT state FROM geo_funnel_sessions WHERE token=$1',[token])).rows[0].state.isTest,true);
  await post('/api/sendpulse-report/receipt',{...who,operation:'complete'});
  const opened=await post('/api/geo-funnel',who);assert.equal(opened.status,200);assert.equal(opened.data.geoStep,'service');
  assert.equal((await post('/api/geo-funnel',{...who,chatId:'990002'})).status,404);
  const page=await fetch(base+'/geo/'+token);assert.equal(page.status,200);assert.match(page.headers.get('cache-control'),/no-store/);
  assert.equal((await post('/geo/'+token+'/action',{choice:'stop',revision:0},false,{Origin:'https://evil.example'})).status,403);
  const stopped=await post('/geo/'+token+'/action',{choice:'stop',revision:0,token:'forged-report-token',subject:'forged-subject'},false);assert.equal(stopped.status,200);assert.equal(stopped.data.geoStopped,'yes');
  const again=await post('/api/geo-funnel',who);assert.equal(again.data.geoStopped,'yes');
 }finally{globalThis.fetch=realFetch;await new Promise(r=>server.close(r));await db.close();}
});
