import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {nativeGeoFlow,nativeGeoOpen,nativeGeoBlocks} from '../geo-native.js';
import {geoView} from '../geo-funnel.js';
const exported=JSON.parse(fs.readFileSync(new URL('../sendpulse-geo-v6.json',import.meta.url)));
test('saved SendPulse v6 graph has exact native keyboards, free-text routes, and a terminal wait screen',()=>{
 assert.equal(exported.flowId,nativeGeoFlow);
 const byKey=new Map(exported.blocks.map(b=>[b.key,b]));
 assert.equal(byKey.get(12).id,nativeGeoOpen);assert.equal(byKey.get(12).to,2);assert.ok(byKey.get(12).geoStepMapping);
 const expected={basic:[3,2,false],service:[10,3,true],need:[10,3,true],offer:[21,1,false],chatgpt:[25,2,false],forecast:[22,1,false],custom:[24,0,true],needfree:[24,0,true]};
 for(const [step,[key,count,input]] of Object.entries(expected)){
  assert.equal(byKey.get(2).cases.find(c=>c.step===step).to,key);
  const b=byKey.get(key);assert.equal(b.id,nativeGeoBlocks[step]);assert.equal(b.messages[0].buttons.length,count);
  assert.equal(b.messages.some(m=>m.type==='userInput'),input);assert.equal(b.to,null);
  for(const button of b.messages[0].buttons){if(button.type==='postback')assert.ok([16,17,18].includes(button.to));else assert.match(button.url,/\/material\/(chatgpt|forecast)$/);}
 }
 const wait=byKey.get(byKey.get(2).default);assert.equal(wait.id,nativeGeoBlocks.audit);assert.equal(wait.messages.length,1);assert.equal(wait.messages[0].buttons.length,0);assert.equal(wait.to,null);
 for(const key of [16,17,18,19,20])assert.equal(byKey.get(key).to,12);
 assert.equal(byKey.get(24).messages[1].variable,'geo_answer');assert.equal(byKey.get(24).messages[1].to,20);assert.equal(byKey.get(24).messages[1].timeoutTo,null);
});
test('missing service suggestions route directly to text input without placeholder buttons',()=>{
 for(const services of [[],['Only one']]){
  const session={revision:1,state:{version:4,flowVersion:5,stage:'service',services,answers:{}}};
  const view=geoView(session,{brand:'Fixture',queryPlan:{services},zoneOfInvisibility:[]},null,'https://fixture.example','native-token','bot');
  assert.equal(view.geoStep,'custom');assert.deepEqual(view.geoActions,[]);assert.equal(view.geoAcceptsText,true);assert.match(view.geoCaption,/Напишіть назву/);
 }
});
