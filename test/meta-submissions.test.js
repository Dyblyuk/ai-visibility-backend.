import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {ConversionOutbox,makeContactEvent} from '../ad-conversions.js';

test('a new submission after 24 hours gets a new Meta event; the same report never changes identity',async()=>{
 const db=new PGlite(),q=new ConversionOutbox(db);await q.init();
 try{
  const first=makeContactEvent('+380000000011',{fbc:'fb.1.100.real'},Date.parse('2026-12-01T10:00Z'));
  await q.enqueue(first);await db.query("UPDATE ad_conversion_outbox SET status='sent',receipt='old-receipt' WHERE platform='meta'");
  const current={...makeContactEvent('+380000000011',{fbc:'fb.1.200.new'},Date.parse('2026-12-03T10:00Z')),submissionId:'a'.repeat(48)};
  const a=await q.enqueueMeta(current),retry=await q.enqueueMeta({...current,time:'2026-12-05T10:00:00Z'});
  assert.notEqual(a.id,first.id);assert.equal(a.id,retry.id);assert.equal(retry.inserted,false);
  const rows=(await db.query("SELECT event_id,payload,status,receipt FROM ad_conversion_outbox WHERE platform='meta' ORDER BY created_at,event_id")).rows;
  assert.equal(rows.length,2);assert.equal(rows.find(r=>r.event_id===first.id).receipt,'old-receipt');
  assert.equal(rows.find(r=>r.event_id===a.id).payload.time,current.time);
 }finally{await db.close();}
});
test('AI and forecast submissions inside one visit share Meta identity and retain first attribution',async()=>{
 const db=new PGlite(),q=new ConversionOutbox(db);await q.init();
 try{
  const first={...makeContactEvent('+380000000012',{fbc:'fb.1.100.first'},Date.parse('2026-12-03T10:00Z')),submissionId:'b'.repeat(48)};
  const a=await q.enqueueMeta(first);
  await db.query('CREATE TABLE forecast_meta_contacts(event_id text primary key,payload jsonb,confirmed_at timestamptz)');
  const forecast={...first,submissionId:'c'.repeat(48),product:'kpi_calculator',attribution:{fbc:'fb.1.200.second'}};
  await db.query('INSERT INTO forecast_meta_contacts VALUES($1,$2::jsonb,$3)',[forecast.id,JSON.stringify(forecast),'2026-12-03T10:10:00Z']);
  await q.importForecastMeta();
  const rows=(await db.query("SELECT * FROM ad_conversion_outbox WHERE platform='meta'")).rows;
  assert.equal(rows.length,1);assert.equal(rows[0].event_id,a.id);assert.equal(rows[0].payload.attribution.fbc,first.attribution.fbc);
  assert.equal((await db.query('SELECT 1 FROM forecast_meta_contacts')).rows.length,0);
  const next=await q.enqueueMeta({...first,submissionId:'d'.repeat(48),time:'2026-12-04T10:01:00Z'});assert.notEqual(next.id,a.id);
 }finally{await db.close();}
});
