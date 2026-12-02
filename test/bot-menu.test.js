import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {PostgresReportStore} from '../report-store.js';
import {GeoStore} from '../geo-funnel.js';
import {botMenu} from '../bot-menu.js';
test('menu isolates delivered reports and preserves the current step and stop state',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 const reports=new PostgresReportStore(db);await reports.init();
 const geoStore=new GeoStore(db,{version:4});await geoStore.init();
 const token='a'.repeat(48),other='b'.repeat(48),draft='c'.repeat(48),subject='owner';
 for(const id of [token,other,draft])await reports.set(id,{brand:id===token?'Green Forest':'Other',queryPlan:{services:['Онлайн-англійська','Розмовні клуби']}});
 for(const [id,who] of [[token,subject],[other,'someone-else']]){await reports.beginPdfDelivery(id,who);await reports.completePdfDelivery(id,who);await geoStore.open(id,who,await reports.get(id));}
 let state=await geoStore.get(token,subject);await geoStore.save(token,subject,state.revision,{...state.state,stage:'custom',answers:{goal:'Довільна задача'},stopped:true,paused:true});
 const run=action=>botMenu({contactProvided:true,db,geoStore,subject,action,base:'https://example.com'});
 const archive=await run('reports');assert.match(archive.tmCaption,/Green Forest/);assert.doesNotMatch(archive.tmCaption,/Other/);assert.equal(archive.tmReportToken,token);assert.ok(archive.tmCaption.length<=1024);
 state=await geoStore.get(token,subject);assert.equal(state.state.stage,'custom');assert.equal(state.state.stopped,true);assert.deepEqual(state.state.answers,{goal:'Довільна задача'});
 await run('open');assert.equal((await geoStore.get(token,subject)).revision,state.revision);
 assert.equal((await run('resume')).tmMode,'geo');state=await geoStore.get(token,subject);assert.equal(state.state.paused,true);assert.equal(state.state.stopped,true);assert.equal(state.state.menuPaused,undefined);
 assert.equal((await botMenu({contactProvided:true,db,geoStore,subject:'new',action:'reports',base:'https://example.com'})).tmMode,'link');
 assert.equal((await run('discuss')).tmMode,'discussion');assert.equal((await run('chatgpt')).tmMode,'chatgpt');
 assert.equal((await db.query('SELECT 1 FROM geo_funnel_jobs')).rows.length,0);assert.equal((await db.query('SELECT 1 FROM geo_funnel_requests')).rows.length,0);
});
test('every menu item during an audit returns its status without queueing or changing the conversation',async t=>{
 const db=new PGlite();t.after(()=>db.close());const reports=new PostgresReportStore(db);await reports.init();const geoStore=new GeoStore(db,{version:4});await geoStore.init();
 const token='d'.repeat(48),subject='owner';await reports.set(token,{brand:'Test'});await reports.beginPdfDelivery(token,subject);await reports.completePdfDelivery(token,subject);await geoStore.open(token,subject,await reports.get(token));
 let s=await geoStore.get(token,subject);await geoStore.save(token,subject,s.revision,{...s.state,stage:'audit'});
 await db.query("INSERT INTO geo_funnel_jobs(id,report_token,data,status) VALUES('job',$1,'{}','running')",[token]);s=await geoStore.get(token,subject);
 for(const action of ['open','ai','reports','discuss','chatgpt','forecast','resume']){const r=await botMenu({contactProvided:true,db,geoStore,subject,action,base:'https://example.com'});assert.equal(r.tmMode,'geo');assert.equal(r.tmReportToken,token);}
 assert.deepEqual(await geoStore.get(token,subject),s);assert.equal((await db.query('SELECT 1 FROM geo_funnel_jobs')).rows.length,1);
 await db.query("UPDATE geo_funnel_jobs SET status='ready'");assert.equal((await botMenu({contactProvided:true,db,geoStore,subject,action:'ai',base:'https://example.com'})).tmMode,'geo');
});
