// Source for the Make code modules. No credentials or customer data live here.
export function validateLead(input) {
  const p=typeof input.lead==='string'?JSON.parse(input.lead):input.lead;
  if(!p||typeof p!=='object')throw Error('Missing lead');
  const digitsOf=v=>{const d=String(v||'').replace(/\D/g,'');return d.length===10&&d[0]==='0'?'38'+d:d;};
  const digits=digitsOf(p.phone),event=String(p.event_id||'');
  const testPhones=String(input.testPhones||'').split(',').map(digitsOf);
  const ignored=p.is_test===true||/^Fixture company$/i.test(p.company||'')||testPhones.includes(digits)||/https?:\/\/(localhost|127\.0\.0\.1)([:/]|$)/i.test(p.comment||'');
  if(ignored)return {ignored:true,event,ack:JSON.stringify({ok:true,ignored:true,event_id:event})};
  if(!/^[1-9]\d{7,14}$/.test(digits))throw Error('Invalid phone');
  if(!/^(ai-report:[a-zA-Z0-9_-]{10,128}|[a-f0-9-]{36})$/.test(event))throw Error('Invalid lead event');
  const clean=(v,n=800)=>String(v??'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,n);
  const parse=v=>typeof v==='string'?JSON.parse(v):v;
  const original=parse(p.crm_json_nastya||'{}');
  const details=clean(p.comment||original.comment||'',9000).replace(/\\n/g,'\n');
  const summary=details+'\nПодія: '+event;
  const client={company:clean(p.company||original.company,200)||'Заявка Top Marketing',person:clean(p.name||original.person,160),phones:['+'+digits],emails:Array.isArray(original.emails)?original.emails:[],lead:true,status_id:1,comment:summary};
  const source=clean(p.source,200).toLowerCase();
  if(source.includes('chatgpt ads'))client.source_id=12;
  else if(source.includes('сайт')||source.includes('website'))client.source_id=10;
  else if(['fb','ig','facebook','instagram'].includes(String(p.utm_source||'').trim().toLowerCase()))client.source_id=9;
  if(Array.isArray(original.custom_fields))client.custom_fields=original.custom_fields;
  return {ignored:false,event,digits,query:digits.slice(-8),client,summary,p};
}

export function prepareCrm(input) {
  const parse=v=>typeof v==='string'?JSON.parse(v):v;
  const lead=parse(input.lead),list=parse(input.list);
  if(Number(input.status)!==200||!Array.isArray(list?.items))throw Error('CRM lookup not confirmed');
  const normalize=v=>{const d=String(v||'').replace(/\D/g,'');return d.length===10&&d[0]==='0'?'38'+d:d;};
  const matches=list.items.filter(c=>(c.phones||[]).some(n=>normalize(n)===lead.digits));
  if(matches.length>1)throw Error('Multiple CRM cards for this phone');
  if(!matches.length&&(list.items.length>=20||Number(list.total||0)>list.items.length))throw Error('Incomplete CRM search');
  const prior=matches[0];
  if(prior){
    if(!Number.isSafeInteger(Number(prior.id))||Number(prior.id)<1)throw Error('Invalid CRM card');
    if(input.seen===true||String(input.seen)==='true'||String(prior.comment||'').includes('Подія: '+lead.event))return {path:'clients/'+prior.id,method:'get',body:'{}',mode:'existing',knownId:prior.id,prior};
    return {path:'clients/'+prior.id+'/comments',method:'post',body:JSON.stringify({note:lead.summary}),mode:'noted',knownId:prior.id,prior};
  }
  const client={...lead.client,main_responsible_id:Number(input.count)%2===0?2:3};
  return {path:'clients',method:'post',body:JSON.stringify(client),mode:'created',knownId:0};
}

export function confirmCrm(input) {
  const parse=v=>typeof v==='string'?JSON.parse(v):v;
  const st=Number(input.status),body=parse(input.response||'{}'),lead=parse(input.lead),prepared=parse(input.prepared);
  if(st<200||st>=300)throw Error('CRM delivery failed: HTTP '+st);
  const id=Number(prepared.mode==='noted'?prepared.knownId:(body.id||body.client?.id||body.data?.id));
  if(!Number.isSafeInteger(id)||id<1)throw Error('CRM did not confirm lead ID');
  const p=lead.p,card=prepared.mode==='noted'?prepared.prior:body;
  const clean=(v,n=450)=>String(v??'').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,n);
  const ai=lead.event.startsWith('ai-report:');
  const lines=[p.lead_kind==='bot_consultation'?'💬 ЗАПИТ НА КОНСУЛЬТАЦІЮ З БОТА':ai?'🆕 ЗАЯВКА З АНАЛІЗАТОРА AI-БРЕНДУ':'🆕 ЗАЯВКА З САЙТУ TOP MARKETING','👤 '+clean(p.name||card.person||'Контакт'),'📞 +'+lead.digits,'🏢 '+clean(p.company||card.company||'—')];
  if(p.lead_kind==='bot_consultation')lines.push('📝 '+clean(p.comment,1200));
  const site=clean(p.website_url||p.website||'',650);if(/^https?:\/\//i.test(site))lines.push('🌐 '+site);
  if(ai)lines.push('📊 AI score: '+clean(p.score??'—',20)+'/100');
  if(card.main_responsible?.name)lines.push('👥 Відповідальний: '+clean(card.main_responsible.name));
  if(card.status?.name)lines.push('📋 Статус: '+clean(card.status.name));
  lines.push('📌 Джерело: '+clean(p.source||'—'));
  for(const k of ['utm_source','utm_medium','utm_campaign','utm_content','utm_term'])if(p[k])lines.push(k+': '+clean(p[k],160));
  lines.push('','🔗 CRM: https://topmarketing.keepincrm.com/#/app/clients/'+id);
  if(ai)lines.push('📄 Аналіз: https://ai-visibility-backend-ybg2.onrender.com/report/'+encodeURIComponent(lead.event.slice(10)));
  return {crm_id:id,event:lead.event,mode:prepared.mode,text:lines.join('\n'),ack:JSON.stringify({ok:true,event_id:lead.event,crm_id:id,sales_delivered:true}),reviewAck:JSON.stringify({ok:false,event_id:lead.event,crm_id:id,sales_delivered:false,review_required:true})};
}
