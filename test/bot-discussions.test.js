import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {BotDiscussions} from '../bot-discussions.js';
import {LeadDeliveryOutbox} from '../lead-delivery.js';
import {validateLead,prepareCrm,confirmCrm} from '../integration/lead-processor.js';
const base='https://example.com',chatId='990001',contact='a'.repeat(24);
async function fixture(t){
 const db=new PGlite(),pool={query:db.query.bind(db),connect:async()=>({query:db.query.bind(db),release(){}})};
 const outbox=new LeadDeliveryOutbox(pool);await outbox.init();const d=new BotDiscussions(pool,{outbox,base});await d.init();t.after(()=>db.close());
 return {db,d,outbox,event:(id,text,chat=chatId)=>({id,chat,contact,direction:1,messageId:100,at:new Date(Date.now()+100).toISOString(),text})};
}
test('a forecast-only contact can discuss a task, retry once and reuse the existing CRM card',async t=>{
 const f=await fixture(t);const args={subject:'fixture',chatId,phone:'+380000000021',context:{company:'Тест',site:base}};
 const row=await f.d.begin(args);assert.equal(f.d.view(row).tmMode,'link');assert.match(f.d.view(row).tmCaption,/Напишіть/);
 assert.equal((await f.d.begin(args)).id,row.id);
 const e=f.event('incoming-1','Потрібно покращити якість заявок із Meta');const reply=await f.d.accept([e]);
 assert.ok(reply.replyBody);assert.equal(JSON.parse(reply.replyBody).contact_id,contact);assert.equal((await f.d.accept([e])).replyBody,null);
 const rows=(await f.db.query('SELECT payload FROM ai_lead_delivery_outbox')).rows;assert.equal(rows.length,1);
 const payload=rows[0].payload,v=validateLead({lead:payload});assert.equal(v.event,row.id);assert.match(v.summary,/якість заявок/);
 const prior={id:42,phones:[args.phone]},prepared=prepareCrm({lead:v,list:{items:[prior]},status:200});assert.equal(prepared.path,'clients/42/comments');
 const ack=confirmCrm({lead:v,prepared,status:200,response:{id:42}});assert.equal(await f.outbox.acceptReceipt(row.id,{ok:true,event_id:row.id,crm_id:42,sales_delivered:true}),true);
 assert.equal(Number((await f.outbox.status(row.id)).crm_id),42);assert.equal(ack.crm_id,42);
 assert.equal((await f.d.receipt({id:row.id,success:true,messageId:'500'})).ok,true);
 assert.equal((await f.d.receipt({id:row.id,success:true,messageId:'500'})).ok,false);
});
test('unrelated chats, navigation and a cancelled question never create requests; owner tests stay out of CRM',async t=>{
 const f=await fixture(t),args={subject:'fixture',chatId,phone:'+380000000022'};
 await f.d.begin(args);assert.equal((await f.d.accept([f.event('other','Потрібен GEO аудит','990002')])).replyBody,null);
 await f.d.cancel(args.subject);assert.equal((await f.d.accept([f.event('cancelled','Потрібен GEO аудит')])).replyBody,null);
 await f.d.begin({...args,test:true});const result=await f.d.accept([f.event('owner','GEO')]);assert.match(JSON.parse(result.replyBody).message.caption,/Тест/);
 assert.equal((await f.db.query('SELECT 1 FROM ai_lead_delivery_outbox')).rows.length,0);
});
