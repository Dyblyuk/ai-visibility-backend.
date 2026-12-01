import test from 'node:test';import assert from 'node:assert/strict';import pg from 'pg';import {PGlite} from '@electric-sql/pglite';
const db=new PGlite();pg.Pool=class{query(s,v){return db.query(s,v)}end(){return db.close()}};
Object.assign(process.env,{REPORT_DATABASE_URL:'postgresql://synthetic-service-pdf',SENDPULSE_TRACKING_SECRET:'synthetic-pdf-secret',GEO_FUNNEL_ENABLED:'true',GEO_FUNNEL_VERSION:'4',GEO_TEST_TELEGRAM_IDS:'990001',GEO_CRM_CONTEXT_WEBHOOK:'',CRM_LEAD_WEBHOOK_URL:'',LEAD_WEBHOOK_URL:'',TELEGRAM_BOT_TOKEN:'',RENDER_EXTERNAL_URL:'https://reports.example.test'});
const realFetch=globalThis.fetch;globalThis.fetch=(u,o)=>{if(!String(u).startsWith('http://127.0.0.1:'))throw Error('Unexpected external call');return realFetch(u,o)};
const {app}=await import('../server.js');app.locals.validateBusinessWebsite=async()=>({website:'https://fixture.example',brand:'Fixture'});
test('service PDF is separate from the basic PDF, cached durably, private and unavailable before a completed audit',async()=>{
 const server=app.listen(0);await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port;
 const post=async(path,body)=>{const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json','x-sendpulse-tracking-secret':process.env.SENDPULSE_TRACKING_SECRET},body:JSON.stringify(body)});return {status:r.status,data:await r.json()}};
 try{
  const report={brand:'Fixture',website:'fixture.example',queryPlan:{services:['ЛОР'],expectedCount:3},engines:[],zoneOfInvisibility:[]};const saved=await post('/api/save-report',report),token=saved.data.token,who={token,chatId:'990001'};
  assert.equal((await fetch(base+'/geo/'+token+'/audit.pdf')).status,404);
  await post('/api/sendpulse-report',{...who,phone:'+380000000001',deliveryMode:'once'});await post('/api/sendpulse-report/receipt',{...who,operation:'complete'});
  const opened=await post('/api/geo-funnel',who);assert.equal(opened.data.geoStep,'basic');
  assert.equal((await fetch(base+'/geo/'+token+'/audit.pdf')).status,404);
  const deep={...report,isServiceAudit:true,ts:Date.now(),niche:'ЛОР',queryPlan:{expectedCount:3},zoneOfInvisibility:[1,2,3].map(n=>({query:'Де знайти ЛОР у Києві? Варіант '+n,analysisVersion:2,engines:{chatgpt:{analysisStatus:'ok',brandRecommended:true,recommendedCompanies:[]}}}))};
  await db.query(`INSERT INTO geo_funnel_jobs(id,report_token,data,status) VALUES ($1,$2,$3::jsonb,'ready')`,['pdf-fixture',token,JSON.stringify({service:'ЛОР',report:deep})]);
  const response=await fetch(base+'/geo/'+token+'/audit.pdf');assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/application\/pdf/);assert.match(response.headers.get('cache-control'),/no-store/);assert.match(response.headers.get('content-disposition'),/Service-Audit/);
  const first=Buffer.from(await response.arrayBuffer());assert.equal(first.subarray(0,5).toString(),'%PDF-');assert.ok(first.length>10000);
  const second=Buffer.from(await (await fetch(base+'/geo/'+token+'/audit.pdf')).arrayBuffer());assert.deepEqual(second,first);assert.deepEqual(Buffer.from((await db.query('SELECT pdf FROM geo_funnel_jobs WHERE report_token=$1',[token])).rows[0].pdf),first);
  const basic=(await db.query('SELECT pdf FROM ai_visibility_reports WHERE token=$1',[token])).rows[0].pdf;assert.notDeepEqual(Buffer.from(basic),first);
 }finally{globalThis.fetch=realFetch;await new Promise(r=>server.close(r));await db.close();}
});
