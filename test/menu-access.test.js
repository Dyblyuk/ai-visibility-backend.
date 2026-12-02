import test from 'node:test';
import assert from 'node:assert/strict';
import {botMenu} from '../bot-menu.js';
import {createContactMenu,hasSharedContact} from '../menu-access.js';
test('unshared contact blocks every menu action before reading or changing report state',async()=>{
 for(const action of ['open','ai','reports','discuss','chatgpt','forecast','resume']){
  const view=await botMenu({contactProvided:false,action,base:'https://example.com',db:{query(){throw Error('must not query reports');}},geoStore:{save(){throw Error('must not alter audit');}}});
  assert.equal(view.geoStep,'contact');
  assert.ok(view.geoCaption.includes('Поділитися контактом'));
  assert.equal(Object.hasOwn(view,'tmReportToken'),false,'preserve the pending lead magnet token');
 }
});
test('commands are granted to one chat, cached, revoked and retried on failure',async()=>{
 let calls=[],clock=0,fail=false;
 const sync=createContactMenu(async(method,body)=>{calls.push({method,body});return {ok:!fail};},{now:()=>clock,ttl:100});
 await sync('374024232',true);await sync('374024232',true);
 assert.equal(calls.length,1);assert.deepEqual(calls[0].body.scope,{type:'chat',chat_id:'374024232'});
 assert.equal(calls[0].body.commands[0].command,'menu');
 await sync('374024232',false);assert.equal(calls[1].method,'deleteMyCommands');
 fail=true;await assert.rejects(sync('374024232',true));fail=false;await sync('374024232',true);
 clock=101;await sync('374024232',true);assert.equal(calls.length,5);
 await assert.rejects(sync('bad',true));
});
test('unresolved or empty SendPulse phone variables never unlock a menu',()=>{
 for(const value of ['',null,undefined,'{{Phone}}','0000000000'])assert.equal(hasSharedContact(value),false);
 assert.equal(hasSharedContact('+380 67 234 56 78'),true);
});
