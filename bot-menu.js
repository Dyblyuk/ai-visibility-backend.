// The menu only navigates delivered reports belonging to this Telegram subject.
// It never starts scans, resends PDFs, creates leads or resets an audit.
import {contactGate} from './menu-access.js';
const clean=v=>String(v??'').replace(/\s+/g,' ').trim();
const esc=v=>String(v).replace(/[&<>\"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const actions=new Set(['open','ai','reports','discuss','chatgpt','forecast','resume']);
const pending=new Set(['queued','running']);
const art='https://top-marketing-kpi-forecast.onrender.com/kpi-calculator/forecast-art/v1/';
async function menuView({db,geoStore,discussions,subject,chatId,phone,isTest=false,action='open',base}){
 if(!actions.has(action))throw Object.assign(Error('Unknown menu action'),{status:422});
 const rows=(await db.query(`SELECT r.token,r.report,d.delivered_at,j.status AS job_status,s.state,s.revision
  FROM ai_visibility_pdf_deliveries d JOIN ai_visibility_reports r ON r.token=d.report_token
  LEFT JOIN geo_funnel_sessions s ON s.token=r.token AND s.subject=d.subject
  LEFT JOIN geo_funnel_jobs j ON j.report_token=r.token
  WHERE d.subject=$1 AND d.delivered_at IS NOT NULL ORDER BY d.delivered_at DESC,r.token DESC LIMIT 20`,[subject])).rows;
 const latest=rows[0],busy=rows.find(r=>pending.has(r.job_status)||(r.job_status==='ready'&&r.state?.stage==='audit'&&!r.state.pdfDelivered));
 const selected=busy||latest;
 const result={ok:true,tmMode:'main',tmCaption:'☰ Меню Top Marketing\n\nОберіть інструмент або поверніться до свого звіту. Ваш поточний крок зберігається.',tmImage:art+'needs.jpg',tmLinkLabel:'🔎 Перевірити сайт',tmLinkUrl:'https://topmarketing.com.ua/tools/ai-visibility',tmReportToken:selected?.token||''};
 if(busy)return {...result,tmMode:'geo'};
 if(discussions){
  await discussions.pauseForecast(chatId);
  if(action!=='discuss')await discussions.cancel(subject);
 }
 // Remember the existing pause value, so opening a menu cannot resubscribe a
 // stopped conversation or resume reminders from a superseded report.
 if(latest?.state&&geoStore){
  const s=structuredClone(latest.state);
  if(action==='resume'&&s.menuPaused){
   s.paused=s.menuPaused.wasPaused;delete s.menuPaused;
   const saved=await geoStore.save(latest.token,subject,latest.revision,s);
   if(!saved)throw Object.assign(Error('Conversation changed; retry menu'),{status:409});
  }else if(action!=='resume'&&!s.menuPaused){
   s.menuPaused={wasPaused:Boolean(s.paused)};s.paused=true;
   const saved=await geoStore.save(latest.token,subject,latest.revision,s);
   if(!saved)throw Object.assign(Error('Conversation changed; retry menu'),{status:409});
  }
 }
 if(action==='resume'&&latest)return {...result,tmMode:'geo'};
 if(action==='discuss'&&discussions){
  let context={company:latest?.report?.brand||'',site:latest?.report?.website||''};
  if(!latest&&discussions.forecastPresent){
   const f=(await db.query('SELECT form FROM growth_forecast_reports WHERE make_chat_id=$1 AND contact_confirmed_at IS NOT NULL ORDER BY contact_confirmed_at DESC LIMIT 1',[String(chatId)])).rows[0]?.form;
   if(f)context={company:f.clinic||'',site:f.site||''};
  }
  const row=await discussions.begin({subject,chatId,phone,context,test:isTest});
  return {...result,...discussions.view(row)};
 }
 if(action==='discuss')return {...result,tmMode:'discussion'};
 if(action==='chatgpt')return {...result,tmMode:'chatgpt'};
 if(action==='reports'&&latest){
  let caption='📄 Ваші AI-звіти\n\n';
  for(const r of rows){
   const date=new Intl.DateTimeFormat('uk-UA',{timeZone:'Europe/Kyiv',day:'2-digit',month:'2-digit'}).format(new Date(r.delivered_at));
   const name=esc(clean(r.report.brand||r.report.website).slice(0,55));
   let line=`• ${name} · ${date}: <a href="${base}/reports/${r.token}.pdf">базовий PDF</a>`;
   if(r.job_status==='ready'&&r.state?.pdfDelivered)line+=` · <a href="${base}/geo/${r.token}/audit.pdf">поглиблений PDF</a>`;
   line+='\n';if(caption.length+line.length>850)break;caption+=line;
  }
  caption+='\nЗа кнопкою нижче — останній PDF. «Продовжити аналіз» поверне до останнього звіту без повторної перевірки.';
  return {...result,tmMode:'reports',tmCaption:caption,tmImage:art+'report.jpg',tmLinkLabel:'📄 Відкрити останній PDF',tmLinkUrl:`${base}/reports/${latest.token}.pdf`};
 }
 if(action==='reports'||action==='resume')return {...result,tmMode:'link',tmCaption:'📄 У цьому Telegram-діалозі ще немає отриманих AI-звітів.\n\nВкажіть сайт в аналізаторі, а після перевірки натисніть «Отримати звіт» — PDF надійде сюди.',tmImage:`${base}/geo-assets/report.jpg`};
 if(action==='ai')return {...result,tmMode:'link',tmCaption:'🔎 Як AI бачить ваш бренд?\n\nПеревірте сайт у ChatGPT, Claude, Gemini та Perplexity: чи рекомендують вас, кого називають замість вас і з чого почати покращення.\n\nПісля перевірки натисніть «Отримати звіт» на сторінці результату. PDF надійде в цей бот.',tmImage:`${base}/geo-assets/service.jpg`};
 if(action==='forecast')return {...result,tmMode:'link',tmCaption:'📊 Прогноз реклами в Google та Meta\n\nОтримайте орієнтир бюджету, можливих звернень і початкову стратегію для свого бізнесу. Виберіть Google Ads, Meta Ads або обидва канали.\n\nЗаповніть калькулятор на сайті та поверніться сюди за кнопкою отримання PDF. Прогноз — розрахунковий сценарій, а не гарантія результатів.',tmImage:art+'report.jpg',tmLinkLabel:'📊 Розрахувати прогноз',tmLinkUrl:'https://services.topmarketing.com.ua/kpi-calculator/'};
 return result;
}
// Reuse the native SendPulse mapping contract, including its existing image and
// caption fields. The action marker is internal to the dedicated menu flow.
export async function botMenu(args){
 if(args.contactProvided!==true)return contactGate(args.base);
 const view=await menuView(args);
 return {...view,reportUrl:args.action||'open',geoStep:view.tmMode,geoCaption:view.tmCaption,geoImageUrl:view.tmImage,geoChoice1:view.tmLinkLabel,geoChoice2:view.tmLinkUrl};
}
