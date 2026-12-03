// Durable handoff: Make's generic HTTP 200 is not a CRM/Sales receipt.
export function crmLeadPayload(lead) {
  const phone=String(lead.phone||'').trim(),a=lead.attribution||{};
  const event=lead.reportToken?'ai-report:'+lead.reportToken:'ai:'+phone;
  const details=['Бренд: '+(lead.brand||'—'),'Ніша: '+(lead.niche||'—'),'AI score: '+(lead.score??'—'),'Сайт: '+(lead.website||'—'),'Report token: '+(lead.reportToken||'—'),'UTM: '+JSON.stringify(a)].join('\n');
  const fields=[['UTM Source','utm_source'],['UTM Medium','utm_medium'],['UTM Campaign','utm_campaign'],['UTM Content','utm_content'],['UTM Term','utm_term'],['oppref','oppref'],['gclid','gclid'],['fbclid','fbclid'],['Landing URL','landing_url'],['Referrer','referrer']]
    .filter(([,k])=>a[k]!=null&&String(a[k]).trim()).map(([name,k])=>({name,value:String(a[k])}));
  const client={company:lead.brand||'AI Brand',person:lead.name||'AI Brand — контакт',lead:true,phones:[phone],emails:lead.email?[lead.email]:[],comment:details,...(fields.length?{custom_fields:fields}:{})};
  const chatgpt=!!a.oppref||(['chatgpt','openai','chatgpt.com'].includes(String(a.utm_source||'').toLowerCase())&&['cpc','paid','paid_social'].includes(String(a.utm_medium||'').toLowerCase()));
  return {event_id:event,source:chatgpt?'AI Brand / ChatGPT Ads':'AI Brand / Telegram SendPulse',name:client.person,phone,email:lead.email||'',company:client.company,website_url:lead.website||'',score:lead.score,comment:details,is_test:false,
    ...Object.fromEntries(['utm_source','utm_medium','utm_campaign','utm_content','utm_term'].map(k=>[k,a[k]||''])),
    crm_json_nastya:JSON.stringify({...client,main_responsible_id:2}),crm_json_yan:JSON.stringify({...client,main_responsible_id:3})};
}

export class LeadDeliveryOutbox {
  constructor(db){this.db=db;}
  async init(){await this.db.query(`CREATE TABLE IF NOT EXISTS ai_lead_delivery_outbox (
    event_id TEXT PRIMARY KEY,report_token TEXT,payload JSONB NOT NULL,status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,next_attempt TIMESTAMPTZ NOT NULL DEFAULT NOW(),crm_id BIGINT,
    sales_delivered BOOLEAN NOT NULL DEFAULT FALSE,error_code TEXT,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);}
  async enqueue(lead){
    const p=crmLeadPayload(lead);
    if(!/^ai-report:[a-zA-Z0-9_-]{10,128}$/.test(p.event_id)||!/^\+?[1-9]\d{7,14}$/.test(p.phone))throw Error('INVALID_LEAD');
    await this.db.query(`INSERT INTO ai_lead_delivery_outbox(event_id,report_token,payload) VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING`,[p.event_id,lead.reportToken,JSON.stringify(p)]);
  }
  async enqueueConsultation(request,db=this.db){
    if(!/^[a-f0-9-]{36}$/.test(request.id)||!/^\+?[1-9]\d{7,14}$/.test(request.phone)||!request.task)throw Error('INVALID_CONSULTATION');
    const context=request.context||{},summary='Запит на консультацію з меню Telegram\nЗадача клієнта: '+request.task+'\nСайт: '+(context.site||'не вказано');
    const client={company:context.company||'Звернення з Telegram',person:context.company||'Контакт Telegram',phones:[request.phone],lead:true,comment:summary};
    const payload={event_id:request.id,lead_kind:'bot_consultation',source:'Telegram / Обговорити задачу',name:client.person,phone:request.phone,company:client.company,website_url:context.site||'',comment:summary,crm_json_nastya:JSON.stringify({...client,main_responsible_id:2}),crm_json_yan:JSON.stringify({...client,main_responsible_id:3})};
    await db.query('INSERT INTO ai_lead_delivery_outbox(event_id,report_token,payload) VALUES($1,$1,$2::jsonb) ON CONFLICT DO NOTHING',[request.id,JSON.stringify(payload)]);
  }
  async claim(){const {rows}=await this.db.query(`UPDATE ai_lead_delivery_outbox SET attempts=attempts+1,next_attempt=NOW()+INTERVAL '2 minutes',updated_at=NOW()
    WHERE event_id=(SELECT event_id FROM ai_lead_delivery_outbox WHERE status='pending' AND next_attempt<=NOW() ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`);return rows[0];}
  async finish(row,ack){await this.db.query(`UPDATE ai_lead_delivery_outbox SET status='sent',crm_id=$2,sales_delivered=TRUE,error_code=NULL,updated_at=NOW() WHERE event_id=$1`,[row.event_id,ack.crm_id]);}
  async acceptReceipt(token,ack){
    const expected=/^[a-f0-9]{8}-[a-f0-9-]{27}$/.test(token)?token:'ai-report:'+token;
    if(ack?.event_id!==expected||!Number.isSafeInteger(ack.crm_id)||ack.crm_id<1)return false;
    if(ack.ok===false&&ack.review_required===true&&ack.sales_delivered===false){
      const {rows}=await this.db.query(`UPDATE ai_lead_delivery_outbox SET status='needs_review',crm_id=$3,error_code='SALES_DELIVERY_UNCONFIRMED',updated_at=NOW()
        WHERE report_token=$1 AND event_id=$2 AND status<>'sent' AND (crm_id IS NULL OR crm_id=$3) RETURNING event_id`,[token,ack.event_id,ack.crm_id]);
      return rows.length===1;
    }
    if(ack.ok!==true||ack.sales_delivered!==true)return false;
    const {rows}=await this.db.query(`UPDATE ai_lead_delivery_outbox SET status='sent',crm_id=$3,sales_delivered=TRUE,error_code=NULL,updated_at=NOW()
      WHERE report_token=$1 AND event_id=$2 AND (crm_id IS NULL OR crm_id=$3) RETURNING event_id`,[token,ack.event_id,ack.crm_id]);
    return rows.length===1;
  }
  async review(row,ack){await this.db.query(`UPDATE ai_lead_delivery_outbox SET status='needs_review',crm_id=$2,error_code='SALES_DELIVERY_UNCONFIRMED',updated_at=NOW() WHERE event_id=$1`,[row.event_id,ack.crm_id]);}
  async retry(row,code){await this.db.query(`UPDATE ai_lead_delivery_outbox SET error_code=$2,next_attempt=NOW()+($3 * INTERVAL '1 second'),updated_at=NOW() WHERE event_id=$1 AND status='pending'`,[row.event_id,code,Math.min(3600,30*2**Math.min(row.attempts,7))]);}
  async status(token){return (await this.db.query('SELECT status,attempts,crm_id,sales_delivered,error_code,created_at,updated_at FROM ai_lead_delivery_outbox WHERE report_token=$1',[token])).rows[0]||null;}
}

export function createLeadDeliveryWorker({outbox,url,fetchFn=fetch,logger=console}){
  let running=false;
  return async()=>{
    if(running||!outbox||!url)return;
    running=true;
    try{
      const row=await outbox.claim();if(!row)return;
      try{
        const response=await fetchFn(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(row.payload),signal:AbortSignal.timeout(60000)});
        if(!response.ok)throw Error('HTTP_'+response.status);
        let ack;try{ack=await response.json();}catch{throw Error('MISSING_RECEIPT');}
        if(ack.review_required===true&&ack.event_id===row.event_id&&Number.isSafeInteger(ack.crm_id)&&ack.crm_id>0){await outbox.review(row,ack);logger.warn('AI Sales delivery needs review',{crm_id:ack.crm_id});return;}
        if(ack.ok!==true||ack.event_id!==row.event_id||!Number.isSafeInteger(ack.crm_id)||ack.crm_id<1||ack.sales_delivered!==true)throw Error('MISSING_RECEIPT');
        await outbox.finish(row,ack);logger.info('AI CRM and Sales delivery accepted',{crm_id:ack.crm_id});
      }catch(error){const code=/^(HTTP_\d+|MISSING_RECEIPT)$/.test(error.message)?error.message:'DELIVERY_ERROR';await outbox.retry(row,code);logger.warn('AI CRM and Sales retry scheduled',{code});}
    }finally{running=false;}
  };
}
