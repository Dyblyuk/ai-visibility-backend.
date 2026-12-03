import {createHash} from 'node:crypto';
const hash=v=>createHash('sha256').update(v).digest('hex');
export async function transaction(db,fn){
 if(typeof db.transaction==='function')return db.transaction(fn);
 const c=await db.connect();try{await c.query('BEGIN');const r=await fn(c);await c.query('COMMIT');return r;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
export async function initMetaSubmissions(db){
 await db.query(`CREATE TABLE IF NOT EXISTS meta_submission_bindings (
  submission_key text PRIMARY KEY,contact_key text NOT NULL,event_id text NOT NULL,event_time timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now())`);
}
export function submissionKey(event){return hash(event.id+':'+event.submissionId);}
export async function resolveMetaSubmission(c,event,{hours=24}={}){
 if(!event.submissionId)return event;
 if(!/^tg_contact_[a-f0-9]{64}$/.test(event.id)||!/^[a-zA-Z0-9:_-]{10,160}$/.test(event.submissionId)||!Number.isFinite(Date.parse(event.time)))throw Error('INVALID_SUBMISSION');
 const key=submissionKey(event);
 await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['meta-contact:'+event.id]);
 let binding=(await c.query('SELECT event_id,event_time FROM meta_submission_bindings WHERE submission_key=$1',[key])).rows[0];
 if(!binding){
  const at=new Date(event.time),since=new Date(at.getTime()-hours*3600000);
  // Include legacy contact-wide rows only inside the current visit window.
  // A successful event from months ago must never swallow a new submission.
  const prior=(await c.query(`SELECT event_id,payload->>'time' AS event_time FROM ad_conversion_outbox
   WHERE platform='meta' AND (event_id=$1 OR payload->>'contactKey'=$1)
    AND (payload->>'time')::timestamptz>$2 AND (payload->>'time')::timestamptz<=$3
    AND status NOT IN ('test_sent','expired') ORDER BY (payload->>'time')::timestamptz DESC LIMIT 1`,[event.id,since,at])).rows[0];
  binding=prior||{event_id:'tg_submission_'+key,event_time:event.time};
  await c.query('INSERT INTO meta_submission_bindings(submission_key,contact_key,event_id,event_time) VALUES($1,$2,$3,$4)',[key,event.id,binding.event_id,binding.event_time]);
 }
 return {...event,contactKey:event.id,id:binding.event_id,time:new Date(binding.event_time).toISOString()};
}
