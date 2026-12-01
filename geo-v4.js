import fs from 'node:fs';
import {buildReportInsights} from './report-insights.js';
import {advanceGeoShort,geoShortView,dueShortNotice,shortMarketingAllowed,migrateGeoShort} from './geo-short.js';

const content=JSON.parse(fs.readFileSync(new URL('./geo-content.json',import.meta.url),'utf8'));
const clean=v=>String(v??'').replace(/\s+/g,' ').trim().slice(0,160);
const escape=v=>String(v).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
const terminal=new Set(['ready','failed','interrupted','limit_reached']);
export const offers=['forecast','chatgpt','followup','tasks'];
export function initialGeoV4(services,now=Date.now()) {
 return {version:4,flowVersion:5,stage:'basic',services,answers:{},managerRequested:false,requestKind:null,topic:null,stopped:false,paused:false,pdfDelivered:false,startedAt:new Date(now).toISOString(),stepAt:now,stepId:0,seen:[],reminded:[],autoCount:0};
}
const moves={
 basic:['service','need','forecast'],custom:['service','menu','closed'],
 need:['need:Рекомендації бренду в AI','need:SEO та GEO разом','need_more'],
 need_more:['need:Зрозуміти, з чого почати','needfree','need'],
 offer:['consultation','forecast','proposal'],forecast:['calc_open','chatgpt','offer'],
 chatgpt:['chatgpt_info','request:ChatGPT Ads','forecast'],chatgpt_info:['request:ChatGPT Ads','followup','offer'],
 followup:['request:Шлях клієнта на сайті','tasks','offer'],
 tasks:['svc_ads','svc_geo','tasks_more'],tasks_more:['svc_site','svc_bot','requestfree'],
 request:['answer:Більше цільових звернень','answer:Масштабувати продажі','requestfree'],
 calc_open:['forecast_link','chatgpt','resume'],calc_result:['request:Прогноз реклами','chatgpt','resume'],
 menu:['forecast','chatgpt','tasks'],menu_more:['followup','tasks','basic'],
 park:['menu','closed','basic'],closed:['basic','menu','closed'],
 accepted:['basic','accepted','accepted'],request_ok:['basic','request_ok','request_ok']
};
function choices(s) {
 if(s.stage==='service')return [s.services[0]?'service:'+s.services[0]:'custom',s.services[1]?'service:'+s.services[1]:'custom','custom'];
 if(s.stage.startsWith('svc_'))return ['request:'+({svc_ads:'Заявки та продажі',svc_geo:'SEO та GEO',svc_site:'Сайт і конверсія',svc_bot:'Бот і CRM'}[s.stage]),'tasks','forecast'];
 if(s.stage==='needfree')return ['need','menu','closed'];
 if(s.stage==='requestfree')return ['request','menu','closed'];
 if(s.stage==='audit')return ['status','status','status'];
 return moves[s.stage]||['basic','menu','closed'];
}
function enter(s,stage,now){s.stage=stage;s.stepAt=now;s.stepId++;s.notice=null;s.reminderFor=null;s.resultNotice=false;if(offers.includes(stage)&&!s.seen.includes(stage))s.seen.push(stage);}
function remember(s){if(!['audit','accepted','request_ok','closed'].includes(s.stage))s.previous={stage:s.stage,topic:s.topic,answers:structuredClone(s.answers)};}
export function nextOffer(s){return offers.find(x=>!s.seen.includes(x));}
export function marketingAllowed(s,now=Date.now()) {
 if(s.flowVersion===5)return shortMarketingAllowed(s,now);
 if(s.stopped||s.paused||['audit','accepted','request_ok','closed','calc_open','calc_wait'].includes(s.stage))return false;
 const start=new Date(s.startedAt).getTime();
 if(!Number.isFinite(start)||now-start>=120*60000||s.autoCount>=10)return false;
 const a=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'});
 const p=Object.fromEntries(a.formatToParts(now).map(p=>[p.type,p.value])),q=Object.fromEntries(a.formatToParts(start).map(p=>[p.type,p.value]));
 return p.year+p.month+p.day===q.year+q.month+q.day&&Number(p.hour)<21;
}
export function dueGeoNotice(s,now=Date.now()) {
 if(s.flowVersion===5)return dueShortNotice(s,now);
 // Existing conversations are not enrolled in a new historical broadcast.
 return null;
}
export async function advanceGeoV4({store,token,subject,report,choice,answer,revision,now=store.clock?.()??Date.now()}) {
 let session=await store.get(token,subject);
 if(!session)throw Error('Recipient mismatch');
 const job=await store.job(token);
 if(session.state.flowVersion===5)return advanceGeoShort({store,token,subject,report,choice,answer,revision,now,session,job});
 // The paid check is atomic from the user's point of view. Every old button,
 // including the fixed native stop button, is inert while it is running.
 if(session.state.stage==='audit'&&(!terminal.has(job?.status)||(job?.status==='ready'&&!session.state.pdfDelivered)))return session;
 if(choice!=='status'&&!session.state.stopped&&!session.state.managerRequested){
  const state=migrateGeoShort(session.state,job,now);
  return await store.save(token,subject,session.revision,state)||store.get(token,subject);
 }
 if(choice==='open'||choice==='status')return session;
 if(Number(revision)!==session.revision)return session;
 const s=structuredClone(session.state),text=clean(answer);
 let action;
 if(choice==='text'&&/^(?:стоп|stop|відписатися|завершити)$/iu.test(text))action='closed';
 else if(choice==='stop')action='closed';
 else if(choice==='text') {
  if(text.length<2)return session;
  if(['service','custom'].includes(s.stage))action='service:'+text;
  else if(['request','requestfree'].includes(s.stage))action='answer:'+text;
  else {s.answers.goal=text;action='offer';}
 } else action=choices(s)[Number(choice)-1];
 if(!action||action==='status')return session;
 if(!s.managerRequested&&!s.stopped)s.paused=false;
 if(action.startsWith('service:')) {
  const old=await store.job(token);
  if(old){s.service=old.data.service;const needsPdf=old.status==='ready';if(needsPdf)s.pdfDelivered=false;enter(s,needsPdf||!terminal.has(old.status)?'audit':'offer',now);s.resultNotice=terminal.has(old.status)&&!needsPdf;}
  else {s.service=action.slice(8);s.auditConfirmed=true;enter(s,'audit',now);}
 } else if(action.startsWith('need:')) {s.answers.goal=action.slice(5);enter(s,'offer',now);}
 else if(action.startsWith('request:')) {s.topic=action.slice(8);s.paused=false;enter(s,'request',now);}
 else if(action.startsWith('answer:')) {s.answers.goal=action.slice(7);s.paused=true;s.managerRequested=true;enter(s,'request_ok',now);}
 else if(['consultation','proposal'].includes(action)) {s.topic='GEO';s.paused=true;s.managerRequested=true;s.requestKind=action;enter(s,'accepted',now);}
 else if(action==='resume') {const prev=s.previous;if(prev){s.topic=prev.topic;enter(s,prev.stage,now);}else enter(s,'menu',now);}
 else if(action==='closed'){s.stopped=true;s.paused=true;enter(s,'closed',now);}
 else if(action==='forecast_link'){return session;}
 else {if(['forecast','menu'].includes(action))remember(s);if(['basic','menu'].includes(action)&&!s.managerRequested){s.stopped=false;s.paused=false;}enter(s,action,now);}
 const saved=await store.save(token,subject,session.revision,s);if(!saved)return store.get(token,subject);
 if(s.stage==='audit'&&s.auditConfirmed)await store.enqueue(token,s.service,report);
 if(s.managerRequested&&!session.state.managerRequested&&!s.isTest)await store.request(token,s.requestKind||'consultation',{brand:report.brand,website:report.website,niche:report.niche,service:s.service,topic:s.topic,answers:s.answers,phone:s.phone||'',reportUrl:`/report/${token}`,requestedAt:new Date(now).toISOString(),meetingConfirmed:false});
 return saved;
}
const images={basic:'report',service:'service',custom:'service',need:'plan',need_more:'plan',needfree:'plan',audit:'audit',offer:'consultation',accepted:'consultation',request_ok:'consultation',request:'consultation',requestfree:'consultation'};
const fm='https://fm.sendpul.se/911733bad820ff33b9a9ebba2d4a2ffe9513477/KPI%20Forecast/';
export function geoViewV4(session,report,job,base,token,metrics,progress,now=Date.now()) {
 if(session.state.flowVersion===5)return geoShortView(session,report,job,base,token,metrics,progress,now);
 const s=session.state,stage=s.stage,reminder=s.notice==='reminder';
 const reminderKey=stage.startsWith('svc_')?'r_svc':({calc_open:'r_calc',need_more:'r_need',tasks_more:'r_tasks',menu_more:'r_menu'}[stage]||'r_'+stage);
 let record=content[reminder?reminderKey:stage]||content[stage]||content.basic;
 let text=record.text.replaceAll('{service}',s.service||'вибрана послуга').replaceAll('{topic}',s.topic||'просування бізнесу').replaceAll('{task}',s.topic||'розвиток бізнесу');
 let labels=[...record.buttons];
 if(stage==='service'){labels=[s.services[0]||'Вписати свій напрям',s.services[1]||'Вписати свій напрям','Вписати свій напрям'];text+='\n\n'+s.services.slice(0,2).map((v,i)=>`${i+1}. ${v}`).join('\n');}
 if(stage==='need'){labels=['Рекомендації бренду в AI','SEO та GEO разом','Інша задача'];}
 if(stage==='need_more'){text='Оберіть задачу або напишіть свій варіант повідомленням.';labels=['Зрозуміти, з чого почати','Написати свою задачу','Повернутись до варіантів'];}
 if(stage==='tasks'){labels=['Більше цільових заявок','Видимість у Google та AI','Ще три варіанти'];}
 if(stage==='tasks_more'){text=content.tasks.text;labels=['Сайт і конверсія','Бот і робота із заявками','Описати свою задачу'];}
 if(stage==='basic')labels=['Проаналізувати послугу','Уточнити мою задачу','Прогноз реклами та стратегія'];
 if(stage==='menu'){labels=['Прогноз бюджету та звернень','Оцінити ChatGPT Ads','Послуги під мою задачу'];}
 if(stage==='menu_more'){text=content.menu.text;labels=['Практична порада','Послуги під мою задачу','Повернутись до AI-звіту'];}
 if(stage==='request'){labels=['Більше цільових звернень','Масштабувати продажі','Написати свою задачу'];}
 if(stage==='audit') {
  const seconds=Math.max(0,Math.floor((now-new Date(job?.created_at||now).getTime())/1000));
  text=job?.status==='ready'?`📄 Перевірку «${s.service}» завершено. Готуємо PDF зі всіма результатами.\n\nНадішлемо файл у цей чат. Дочекайтеся документа — після нього з’являться наступні пропозиції.`:`⏳ Ваш аналіз «${s.service}» готується.\n\nОрієнтовно 2–3 хвилини; інколи перевірка триває довше.\n${progress.label}\nМинуло: ${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}.\n\nPDF із результатом надішлемо сюди автоматично. Під час перевірки інші кроки не запускаються.`;
  labels=[];
 }
 if(stage==='offer'&&s.resultNotice){
  const d=job?.status==='ready'?buildReportInsights(job.data.report):null;
  const result=d?`✅ Аналіз «${s.service}» готовий. Рекомендують у ${d.checkedAnswers?Math.round(100*d.summary.totalRecommended/d.checkedAnswers)+'% ('+d.summary.totalRecommended+'/'+d.checkedAnswers+')':'недостатньо даних'} перевірених відповідей.\n${d.topFinding}\n\n`:'Не вдалося завершити перевірку. Базовий звіт збережено.\n\n';
  text=result+content.offer.text;
 }
 if(stage==='offer')labels=['Так, хочу розбір','Поки не готовий','Підготувати GEO-пропозицію'];
 if(stage==='forecast'){
  text='🔮 Який бюджет закласти на Google Ads і скільки звернень можна очікувати?\n\nПерсональний прогноз допоможе оцінити:\n• стартовий рекламний бюджет;\n• можливу кількість і вартість звернень;\n• які напрями варто просувати першими;\n• початкову стратегію запуску.\n\nТак ви зможете оцінити доцільність реклами до витрат на запуск. Це розрахунковий сценарій на основі ваших даних, а не гарантія результату.';
  labels=['Розрахувати бюджет і звернення','Дізнатися про ChatGPT Ads','Розібрати мій GEO-звіт'];
 }
 if(stage==='chatgpt'){
  text='💬 Чи може ChatGPT Ads стати ще одним джерелом цільових звернень для вашого бізнесу?\n\nПеред тестом перевіримо:\n• чи підходять ваш продукт і географія;\n• яку пропозицію показувати потенційному клієнту;\n• куди вести людину після реклами;\n• як оцінювати якість заявок і доцільність масштабування.\n\nПерегляньте умови пілоту або залиште задачу — оцінимо цей канал саме для вашого бізнесу.';
  labels=['Переглянути умови ChatGPT Ads','Оцінити для мого бізнесу','Прогноз бюджету та звернень'];
 }
 if(stage==='chatgpt_info')labels=['Оцінити ChatGPT Ads для мене','Чекліст перед запуском реклами','Розібрати мій GEO-звіт'];
 if(stage==='followup')labels=['Розібрати шлях до заявки','Послуги під мою задачу','Повернутись до GEO-розбору'];
 if(stage==='calc_open'){text='🔮 Отримайте прогноз Google Ads для свого бізнесу: орієнтир бюджету, можливої кількості й вартості звернень та початкову стратегію.\n\nНатисніть «Розрахувати бюджет і звернення». Або можете оцінити ChatGPT Ads чи розібрати свій GEO-звіт.';labels=['Розрахувати бюджет і звернення','Дізнатися про ChatGPT Ads','Розібрати мій GEO-звіт'];}
 if(['custom','needfree','requestfree'].includes(stage))labels=['Повернутись до попереднього кроку','Усі можливості','Завершити перегляд'];
 if(['accepted','request_ok'].includes(stage))labels=['Мій AI-звіт','Запит уже збережено','Чекаю на менеджера'];
 if(stage==='closed')labels=['Повернутись до AI-звіту','Усі можливості','Залишити повідомлення зупиненими'];
 let image=`${base}/geo-assets/${images[stage]||'plan'}.jpg`;
 if(['forecast','calc_open','calc_result'].includes(stage))image=fm+'report.jpg';
 if(['chatgpt','chatgpt_info'].includes(stage))image='https://topmarketing.com.ua/__l5e/assets-v1/370225c8-f26b-4f4b-b838-4fcee2a0a264/chatgpt-nurture-v2-step2-pilot-2026-11-04.png';
 if(stage==='followup')image=fm+'checklist.jpg';
 const page=`${base}/geo/${token}`;
const appendix=stage==='calc_open'?`\n\n<a href="${page}/material/forecast">Розрахувати бюджет і звернення</a>`:s.resultNotice&&job?.status==='ready'?`\n\n<a href="${page}/audit">Відповіді AI, конкуренти та джерела</a>`:'';
 if(!/^[\p{Emoji_Presentation}]/u.test(text))text='💡 '+text;
 // Keep valid HTML entities and UTF-16 surrogate pairs at Telegram's limit.
 let caption='';for(const char of text){const next=escape(char);if(caption.length+next.length+appendix.length>1010)break;caption+=next;}
 return {ok:true,geoCaption:caption+appendix,geoImageUrl:image,geoStep:stage,geoChoice1:clean(labels[0]||'Аналіз готується').slice(0,50),geoChoice2:clean(labels[1]||'Дочекайтеся PDF').slice(0,50),geoChoice3:clean(labels[2]||'Результат надійде автоматично').slice(0,50),geoHasChoices:stage!=='audit',geoRevision:session.revision,geoPageUrl:page,geoAuditUrl:page+'/audit',geoPdfUrl:page+'/audit.pdf',geoPlanUrl:page+'/plan',geoStopped:s.stopped?'yes':'no',geoJobStatus:job?.status||'none',geoProgress:progress,geoJobCreatedAt:job?.created_at||null,geoNotificationSent:job?.notification?.terminal===true,basicMetrics:metrics};
}

