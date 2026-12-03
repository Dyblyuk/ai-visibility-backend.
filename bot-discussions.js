import {randomUUID} from 'node:crypto';
import {normalizePhone} from './ad-conversions.js';

const clean=v=>String(v??'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'').trim();
const navigation=/^(?:\/\w+|стоп|меню|поки перегляну|хочу розбір|обрати задачу|інші матеріали|своя задача|більше заявок|якісніші заявки|дешевші заявки|більше продажів|планую запуск)$/iu;
export class BotDiscussions {
 constructor(db,{outbox,base,clock=Date.now}={}){this.db=db;this.outbox=outbox;this.base=base;this.clock=clock;}
 async init(){
  await this.db.query(`CREATE TABLE IF NOT EXISTS bot_discussions (
   id text PRIMARY KEY,subject text NOT NULL,chat_id text NOT NULL,phone text NOT NULL,
   context jsonb NOT NULL DEFAULT '{}',status text NOT NULL DEFAULT 'awaiting',
   event_id text UNIQUE,task text,test boolean NOT NULL DEFAULT false,
   reply_status text,reply_message_id text,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now())`);
  await this.db.query('ALTER TABLE bot_discussions ADD COLUMN IF NOT EXISTS clarified_at timestamptz');
  await this.db.query('CREATE INDEX IF NOT EXISTS bot_discussions_subject ON bot_discussions(subject,created_at DESC)');
  const present=(await this.db.query("SELECT to_regclass('forecast_make_runs') IS NOT NULL AS present")).rows[0].present;
  if(present)await this.db.query('ALTER TABLE forecast_make_runs ADD COLUMN IF NOT EXISTS menu_paused boolean NOT NULL DEFAULT false');
  this.forecastPresent=present;
 }
 async pauseForecast(chatId){if(this.forecastPresent)await this.db.query("UPDATE forecast_make_runs SET menu_paused=true WHERE chat_id=$1 AND marketing AND stage NOT IN ('stopped','booked')",[String(chatId)]);}
 async cancel(subject){await this.db.query("UPDATE bot_discussions SET status='cancelled',updated_at=now() WHERE subject=$1 AND status='awaiting'",[subject]);}
 async begin({subject,chatId,phone,context={},test=false}){
  const normalized=normalizePhone(phone);if(!normalized||!/^\d{4,20}$/.test(String(chatId)))throw Error('Verified contact required');
  const c=await this.db.connect();try{
   await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['discussion:'+subject]);
   let r=(await c.query("SELECT * FROM bot_discussions WHERE subject=$1 AND status IN ('awaiting','queued') AND created_at>now()-interval '24 hours' ORDER BY created_at DESC LIMIT 1",[subject])).rows[0];
   if(!r)r=(await c.query('INSERT INTO bot_discussions(id,subject,chat_id,phone,context,test) VALUES($1,$2,$3,$4,$5::jsonb,$6) RETURNING *',[randomUUID(),subject,String(chatId),normalized,JSON.stringify(context),test])).rows[0];
   await c.query('COMMIT');return r;
  }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
 }
 view(row){
  const queued=row.status==='queued';
  return {tmMode:'link',tmImage:this.base+'/geo-assets/consultation.jpg',tmCaption:queued
   ?'✅ Ваше звернення вже збережено й передається команді. Менеджер уточнить деталі та узгодить наступний крок. Повторно надсилати номер чи сайт не потрібно.'
   :'💬 Яку задачу ви хочете обговорити?\n\nНапишіть одним повідомленням, що зараз потрібно бізнесу: GEO та SEO-просування, більше якісних заявок, покращення Google чи Meta Ads або інша задача.\n\nДостатньо 1–2 речень. Контакт уже збережений; передамо вашу відповідь команді. Якщо зручніше — можна написати напряму за кнопкою.',
   tmLinkLabel:'💬 Написати менеджеру напряму',tmLinkUrl:'https://t.me/topmarketingd'};
 }
 async accept(events){
  if(!Array.isArray(events)||events.length>30)throw Object.assign(Error('Invalid events'),{status:422});
  let replyBody=null,replyId=null;
  for(const e of events){
   if(e?.direction!==1||!/^\d{4,20}$/.test(String(e.chat||''))||!/^[a-f0-9]{24}$/.test(e.contact||'')||!(/^[\w:.-]{1,120}$/).test(e.id||'')||!/^\d+$/.test(String(e.messageId||''))||!Number.isFinite(Date.parse(e.at)))continue;
   const text=clean(e.text).slice(0,1200);if(!text)continue;
   const c=await this.db.connect();try{
    await c.query('BEGIN');
    const r=(await c.query("SELECT * FROM bot_discussions WHERE chat_id=$1 AND status='awaiting' AND created_at>now()-interval '24 hours' AND created_at<=$2 ORDER BY created_at DESC LIMIT 1 FOR UPDATE",[String(e.chat),e.at])).rows[0];
    if(!r){await c.query('COMMIT');continue;}
    if(/^(?:\/|стоп$|меню$)/iu.test(text)){await c.query("UPDATE bot_discussions SET status='cancelled' WHERE id=$1",[r.id]);await c.query('COMMIT');continue;}
    if(navigation.test(text)||text.includes('{{')||/^\+?[\d\s()-]{8,}$/.test(text)||[...text].length<2||!/[\p{L}]/u.test(text)){
     if(!r.clarified_at){await c.query('UPDATE bot_discussions SET clarified_at=now() WHERE id=$1',[r.id]);replyBody=JSON.stringify({contact_id:e.contact,message:{type:'photo',photo:this.base+'/geo-assets/consultation.jpg',caption:'✍️ Напишіть вашу задачу звичайним повідомленням. Наприклад: «Хочу більше якісних заявок із Meta» або «Потрібне GEO-просування сайту». Старі кнопки можна пропустити.'}});}
     await c.query('COMMIT');continue;
    }
    if(!r.test)await this.outbox.enqueueConsultation({...r,task:text},c);
    await c.query("UPDATE bot_discussions SET status='queued',event_id=$2,task=$3,reply_status='sending',updated_at=now() WHERE id=$1",[r.id,e.id,text]);
    await c.query('COMMIT');
    const caption=(r.test?'🧪 Тестове звернення збережено.\n\n':'✅ Вашу задачу збережено.\n\n')+text.slice(0,380)+'\n\n'+(r.test?'Тест не створює заявки в CRM і Sales.':'Передаємо її команді разом із вашим контактом. Менеджер уточнить деталі та узгодить консультацію. Повторно вводити номер не потрібно.');
    replyBody=JSON.stringify({contact_id:e.contact,message:{type:'photo',photo:this.base+'/geo-assets/consultation.jpg',caption,reply_markup:{remove_keyboard:true}}});replyId=r.id;
   }catch(error){await c.query('ROLLBACK');if(error.code!=='23505')throw error;}finally{c.release();}
  }
  return {ok:true,replyBody,replyId};
 }
 async receipt({id,success,messageId}){
  if(!/^[a-f0-9-]{36}$/.test(String(id||'')))return {ok:false};
  const valid=success===true&&/^\d{1,20}$/.test(String(messageId||''));
  const r=await this.db.query("UPDATE bot_discussions SET reply_status=$2,reply_message_id=$3,updated_at=now() WHERE id=$1 AND reply_status='sending' RETURNING id",[id,valid?'sent':'unknown',valid?String(messageId):null]);
  return {ok:r.rows.length===1};
 }
}
