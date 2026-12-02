import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {LeadDeliveryOutbox,createLeadDeliveryWorker,crmLeadPayload} from '../lead-delivery.js';
import {validateLead,prepareCrm,confirmCrm} from '../integration/lead-processor.js';

const lead={phone:'+380000000001',brand:'Компанія «Тест»',website:'https://example.com',niche:'Освіта\nКурси',reportToken:'test_report_delivery_123',score:50,attribution:{utm_source:'fb',utm_campaign:'ai_brand'}};
const quiet={info(){},warn(){}};
test('lead survives restart; generic accepted response retries; only exact CRM/Sales receipt completes it',async()=>{
 const db=new PGlite();let outbox=new LeadDeliveryOutbox(db);await outbox.init();
 try{
  await Promise.all([outbox.enqueue(lead),outbox.enqueue(lead)]);
  outbox=new LeadDeliveryOutbox(db);
  let calls=0;
  let tick=createLeadDeliveryWorker({outbox,url:'https://example.com/hook',logger:quiet,fetchFn:async()=>{calls++;return new Response('Accepted');}});
  await Promise.all([tick(),tick()]);
  assert.equal(calls,1);let row=await outbox.status(lead.reportToken);assert.equal(row.status,'pending');assert.equal(row.error_code,'MISSING_RECEIPT');
  await db.query('UPDATE ai_lead_delivery_outbox SET next_attempt=NOW()');
  tick=createLeadDeliveryWorker({outbox,url:'https://example.com/hook',logger:quiet,fetchFn:async()=>Response.json({ok:true,event_id:'wrong',crm_id:42,sales_delivered:true})});
  await tick();assert.equal((await outbox.status(lead.reportToken)).status,'pending');
  await db.query('UPDATE ai_lead_delivery_outbox SET next_attempt=NOW()');
  tick=createLeadDeliveryWorker({outbox,url:'https://example.com/hook',logger:quiet,fetchFn:async()=>{calls++;return Response.json({ok:true,event_id:crmLeadPayload(lead).event_id,crm_id:42,sales_delivered:true});}});
  await tick();row=await outbox.status(lead.reportToken);assert.equal(row.status,'sent');assert.equal(Number(row.crm_id),42);assert.equal(row.sales_delivered,true);
  await outbox.enqueue(lead);await tick();assert.equal(calls,2);
  const uncertain={...lead,reportToken:'test_uncertain_delivery_123'};await outbox.enqueue(uncertain);
  const review=createLeadDeliveryWorker({outbox,url:'https://example.com/hook',logger:quiet,fetchFn:async()=>Response.json({ok:false,event_id:crmLeadPayload(uncertain).event_id,crm_id:99,review_required:true})});
  await review();assert.equal((await outbox.status(uncertain.reportToken)).status,'needs_review');
  await review();assert.equal((await outbox.status(uncertain.reportToken)).attempts,1);
  assert.equal(await outbox.acceptReceipt(uncertain.reportToken,{ok:false,event_id:crmLeadPayload(uncertain).event_id,crm_id:99,sales_delivered:false,review_required:true}),true);
  assert.equal(await outbox.acceptReceipt(uncertain.reportToken,{ok:true,event_id:'wrong',crm_id:99,sales_delivered:true}),false);
  assert.equal(await outbox.acceptReceipt(uncertain.reportToken,{ok:true,event_id:crmLeadPayload(uncertain).event_id,crm_id:99,sales_delivered:true}),true);
  const saved=await outbox.status(uncertain.reportToken);assert.equal(saved.status,'sent');
  assert.equal(await outbox.acceptReceipt(uncertain.reportToken,{ok:false,event_id:crmLeadPayload(uncertain).event_id,crm_id:99,sales_delivered:false,review_required:true}),false);
  await outbox.retry({event_id:crmLeadPayload(uncertain).event_id,attempts:5},'HTTP_503');
  assert.equal((await outbox.status(uncertain.reportToken)).error_code,null);
 }finally{await db.close();}
});

test('Make processor preserves JSON and source, reuses exact phone card, fails closed on CRM ambiguity/errors',()=>{
 const p=crmLeadPayload(lead),v=validateLead({lead:JSON.stringify(p)});
 assert.equal(v.client.source_id,9);assert.ok(v.summary.includes('Освіта\nКурси'));assert.ok(v.summary.includes('Подія: ai-report:'));
 const existing={id:123,phones:['0000000001'],comment:'old',person:'Людина'};
 // An exact international number is required; a similar suffix is not enough.
 const c={...existing,phones:[lead.phone]};
 const prepared=prepareCrm({lead:v,list:{items:[c]},status:200,count:0});
 assert.equal(prepared.path,'clients/123/comments');assert.equal(JSON.parse(prepared.body).note,v.summary);
 const repeat=prepareCrm({lead:v,list:{items:[c]},status:200,count:0,seen:true});assert.equal(repeat.method,'get');
 const done=confirmCrm({lead:v,prepared:repeat,status:200,response:c});assert.equal(done.crm_id,123);assert.match(done.text,/АНАЛІЗАТОРА AI-БРЕНДУ/);
 assert.throws(()=>prepareCrm({lead:v,list:{items:[c,c]},status:200}),/Multiple/);
 assert.throws(()=>confirmCrm({lead:v,prepared,status:403,response:{}}),/HTTP 403/);
 assert.equal(validateLead({lead:{...p,company:'Fixture company'}}).ignored,true);
 assert.equal(validateLead({lead:p,testPhones:lead.phone}).ignored,true);
});
