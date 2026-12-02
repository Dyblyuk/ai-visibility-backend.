// Conversation v5 uses the existing durable v4 storage/Make transport.
// No new scans, CRM leads or delayed subscriber broadcasts are created here.
const clean=v=>String(v??'').replace(/\s+/g,' ').trim().slice(0,160);
const escape=v=>String(v).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
const terminal=new Set(['ready','failed','interrupted','limit_reached']);
const offers=['chatgpt','forecast'];
const inputs=new Set(['service','custom','need','needfree']);
export function migrateGeoShort(old,job,now){
 const stage=old.stage==='audit'?'audit':job?.status==='ready'&&old.pdfDelivered?'offer':'basic';
 return {...old,flowVersion:5,stage,stepAt:now,stepId:(old.stepId||0)+1,notice:null,resultNotice:false,reminded:[],autoCount:0,
  seen:(old.seen||[]).filter(x=>offers.includes(x)),startedAt:new Date(now).toISOString()};
}
export function shortMarketingAllowed(s,now=Date.now()){
 if(s.stopped||s.paused||s.managerRequested||['audit','accepted','request_ok','closed','calc_open','calc_wait','forecast'].includes(s.stage))return false;
 const start=new Date(s.startedAt).getTime();
 if(!Number.isFinite(start)||now-start>=120*60000||s.autoCount>=3)return false;
 const format=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'});
 const a=Object.fromEntries(format.formatToParts(now).map(x=>[x.type,x.value])),b=Object.fromEntries(format.formatToParts(start).map(x=>[x.type,x.value]));
 return a.year+a.month+a.day===b.year+b.month+b.day&&Number(a.hour)<21;
}
export function dueShortNotice(s,now=Date.now()){
 if(!shortMarketingAllowed(s,now))return null;
 const elapsed=now-Number(s.stepAt);
 // After a delayed wake-up send only the next offer, never a burst of reminders.
 if(elapsed>=10*60000){const stage=offers.find(x=>!(s.seen||[]).includes(x));return stage?{kind:'offer',stage}:null;}
 // A reminder only helps when the person has already started a question.
 if(inputs.has(s.stage)&&elapsed>=5*60000&&!(s.reminded||[]).length)return {kind:'reminder',stage:s.stage};
 return null;
}
function enter(s,stage,now){s.stage=stage;s.stepAt=now;s.stepId=(s.stepId||0)+1;s.notice=null;s.resultNotice=false;delete s.pendingInput;if(offers.includes(stage)&&!s.seen.includes(stage))s.seen.push(stage);}
function request(s,topic,goal,now){s.topic=topic;s.answers.goal=goal;s.paused=true;s.managerRequested=true;s.requestKind='consultation';enter(s,'request_ok',now);}
function actionFor(s,n){
 const moves={basic:['service','need'],service:[s.services[0]?'service:'+s.services[0]:'custom',s.services[1]?'service:'+s.services[1]:'custom','custom'],
  custom:['service'],need:['request:SEO та GEO','request:Ефективність маркетингу','needfree'],needfree:['need'],
  offer:['request:Аудит і GEO-стратегія'],chatgpt:['chatgpt_link','request:ChatGPT Ads'],forecast:['forecast_link']};
 return moves[s.stage]?.[n-1];
}
export async function advanceGeoShort({store,token,subject,report,choice,answer,revision,now,session,job}){
 // Keep every old click inert until the file has actually reached Telegram.
 if(session.state.stage==='audit'&&(!terminal.has(job?.status)||(job?.status==='ready'&&!session.state.pdfDelivered)))return session;
 if(choice==='open'||choice==='status')return session;
 if(Number(revision)!==session.revision)return session;
 const s=structuredClone(session.state),text=clean(answer);
 s.answers||={};s.seen||=[];s.reminded||=[];
 if(s.managerRequested||s.stopped)return session;
 let action;
 if(choice==='stop'||choice==='text'&&/^(?:стоп|stop|відписатися|завершити)$/iu.test(text))action='closed';
 else if(choice==='text'){
  if(text.length<2)return session;
  const context=s.pendingInput||s.stage;
  if(['service','custom'].includes(context))action='service:'+text;
  else {request(s,context==='needfree'?'Інша задача':'Запитання щодо звіту',text,now);action='saved_request';}
 }else action=actionFor(s,Number(choice));
 if(!action||['chatgpt_link','forecast_link'].includes(action))return session;
 if(action.startsWith('service:')){
  if(job){s.service=job.data.service;if(job.status==='ready')s.pdfDelivered=false;enter(s,!terminal.has(job.status)||job.status==='ready'?'audit':'offer',now);s.resultNotice=terminal.has(job.status)&&job.status!=='ready';}
  else {s.service=action.slice(8);s.auditConfirmed=true;enter(s,'audit',now);}
 }else if(action.startsWith('request:')){
  const topic=action.slice(8);
  request(s,topic,topic==='Аудит і GEO-стратегія'?`Розібрати звіт${s.service?' за послугою «'+s.service+'»':''}, визначити пріоритети аудиту та GEO-стратегію`:topic==='ChatGPT Ads'?'Оцінити ChatGPT Ads для мого бізнесу':topic==='SEO та GEO'?'Обговорити просування бізнесу в Google та AI':'Покращити результати поточних інструментів маркетингу',now);
 }else if(action==='closed'){s.stopped=true;s.paused=true;enter(s,'closed',now);}
 else if(action!=='saved_request')enter(s,action,now);
 const saved=await store.save(token,subject,session.revision,s);if(!saved)return store.get(token,subject);
 if(s.stage==='audit'&&s.auditConfirmed)await store.enqueue(token,s.service,report);
 if(s.managerRequested&&!session.state.managerRequested&&!s.isTest)await store.request(token,'consultation',{
  brand:report.brand,website:report.website,niche:report.niche,service:s.service,topic:s.topic,answers:s.answers,phone:s.phone||'',
  reportUrl:`/report/${token}`,requestedAt:new Date(now).toISOString(),meetingConfirmed:false});
 return saved;
}
export function geoShortView(session,report,job,base,token,metrics,progress,now=Date.now()){
 const s=session.state,stage=s.stage,reminder=s.notice==='reminder',page=`${base}/geo/${token}`;
 const native=(text,choice)=>({text,choice});
 let labels=[],text='',image='plan',input=false;
 const pct=metrics.recommendationPercent===null?'немає достатньо даних':`${metrics.recommendationPercent}% (${metrics.recommendedAnswers}/${metrics.checkedAnswers})`;
 if(stage==='basic'){
  image='report';
  text=`📄 AI-звіт для ${clean(report.brand||report.website)} вже у PDF вище. Як його читати:\n\n🧠 Знання бренду — ${metrics.recognitionScore==null?'недостатньо даних':metrics.recognitionScore+'/100'}: наскільки точно AI описує вас.\n🎯 Рекомендації — ${pct}: як часто AI радить вас у перевірених відповідях.\n🏁 Конкуренти — кого рекомендують замість вас і за якими запитами.\n🔎 Повнота — ${metrics.coveragePercent}% відповідей; пропуски не вважаємо негативними оцінками.\n\nЦе результати цієї вибірки, а не відсоток впізнаваності серед усіх користувачів. У PDF — відповіді AI, конкуренти й наступні кроки.\n\nПеревіримо одну послугу детальніше? Або обговорімо вашу задачу.`;
  labels=[native('🔎 Детальний аналіз послуги',1),native('💬 Обговорити задачу',2)];
 }else if(stage==='service'){
  image='service';text=reminder?'🔎 Залишився один крок: виберіть послугу або напишіть її назву. Перевіримо три запити у чотирьох AI-системах і надішлемо PDF: рекомендації, конкуренти та пріоритетні дії.':'🔎 Яку одну послугу або напрям перевірити?\n\nОтримаєте PDF: три цільові запити у ChatGPT, Claude, Gemini й Perplexity, кого рекомендують замість вас та з чого почати покращення.\n\nВиберіть нижче або напишіть назву повідомленням.';
  labels=(s.services||[]).slice(0,2).map((x,i)=>native(clean(x),i+1));labels.push(native('✍️ Вписати іншу послугу',3));input=true;
  if((s.services||[]).length<2){labels=[];text='✍️ Напишіть назву однієї послуги або напряму повідомленням.\n\nПеревіримо три запити у ChatGPT, Claude, Gemini та Perplexity. Надішлемо PDF: кого рекомендують замість вас і які дії варто розглянути.';}
 }else if(stage==='custom'){
  image='service';text=reminder?'✍️ Напишіть лише назву послуги — цього досить, щоб запустити перевірку. PDF покаже, чи рекомендують вас і яких конкурентів AI називає замість вас.':'✍️ Напишіть назву однієї послуги або напряму повідомленням.\n\nНаприклад: «Лікування спини у Києві». Після відповіді одразу запустимо аналіз.';input=true;
 }else if(stage==='need'){
  text=reminder?'💬 Щоб передати звернення потрібному спеціалісту, виберіть тему. Команда врахує ваш звіт і зв’яжеться для обговорення задачі.':'💬 Що саме хочете обговорити?\n\nВиберіть тему — передамо її разом зі звітом команді. Менеджер зв’яжеться, уточнить задачу та узгодить наступний крок.';
  labels=[native('🔎 GEO та SEO-просування',1),native('📈 Ефективність маркетингу',2),native('✍️ Інша задача або запитання',3)];
 }else if(stage==='needfree'){
  text=reminder?'✍️ Опишіть задачу чи запитання одним повідомленням. Передамо його разом зі звітом — вам не доведеться пояснювати все спочатку.':'✍️ Опишіть одним повідомленням, що хочете покращити або про що запитати. Передамо звернення команді разом із вашим звітом.';input=true;
 }else if(stage==='audit'){
  image='audit';const seconds=Math.max(0,Math.floor((now-new Date(job?.created_at||now).getTime())/1000));
  text=job?.status==='ready'?`📄 Перевірку «${s.service}» завершено. Готуємо та надсилаємо PDF.\n\nЗалишайтеся в чаті: файл з результатами й планом дій надійде автоматично.`:`⏳ Ваш аналіз «${s.service}» готується.\n\nОрієнтовно 2–3 хвилини; за повільних відповідей AI може знадобитися більше часу.\n\n${progress.label}\nМинуло: ${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}.\n\nЗалишайтеся в чаті — PDF із результатами й планом дій надішлемо автоматично. Під час перевірки інші кроки не запускаються.`;
 }else if(stage==='offer'){
  image='consultation';text=(s.resultNotice&&job?.status!=='ready'?'Не вдалося завершити поглиблену перевірку. Ваш базовий звіт збережено.\n\n':'📄 Поглиблений PDF уже у вас. Наступний крок — зрозуміти, що впроваджувати.\n\n')+'На онлайн-розборі з Віталієм Диблюком:\n• пояснимо результати AI та переваги конкурентів;\n• визначимо, що перевірити у технічній частині й контенті сайту;\n• обговоримо пріоритетні послуги та GEO-стратегію;\n• узгодимо обсяг аудиту й індивідуальної пропозиції.\n\nНатисніть кнопку — менеджер зв’яжеться та узгодить зручний час.';
  labels=[native('💬 Обговорити аудит і стратегію',1)];
 }else if(stage==='chatgpt'){
  image='chatgpt';text='💬 ChatGPT Ads — реклама в ChatGPT для вашого бізнесу.\n\nОцінимо, чи може канал приносити цільові звернення саме вам:\n• перевіримо нішу та географію запуску;\n• підготуємо пропозицію, оголошення й сторінку;\n• узгодимо бюджет тесту та оцінку якості заявок.\n\nПрезентацію з підходом агенції та умовами пілоту надішлемо окремим PDF. За кнопкою — актуальна сторінка послуги з описом запуску.';
  labels=[{text:'🔎 Детальніше про ChatGPT Ads',url:page+'/material/chatgpt'},native('💬 Оцінити для мого бізнесу',2)];
 }else if(stage==='forecast'||stage==='calc_open'){
  image='forecast';text='🔮 Прогноз реклами в Google та Meta: бюджет, звернення й початкова стратегія для вашого бізнесу.\n\nУ калькуляторі можна вибрати Google Ads, Meta Ads (Facebook та Instagram) або обидва канали.\n\nОтримаєте:\n• орієнтир бюджету запуску;\n• можливу кількість і вартість звернень;\n• пріоритетні напрями та стратегію старту.\n\nКнопка відкриє калькулятор на сайті. Заповніть дані — прогноз надійде PDF-файлом у цей самий бот.\n\nЦе розрахунковий сценарій, а не гарантія результату.';
  labels=[{text:'🔮 Отримати прогноз і стратегію',url:page+'/material/forecast'}];
 }else if(['accepted','request_ok'].includes(stage)){
  image='consultation';text=`✅ Ваш запит передано команді.\n\nТема: ${s.topic||'Обговорення звіту'}.\n${s.answers?.goal?'Задача: '+s.answers.goal+'\n':''}\nМенеджер зв’яжеться з вами, уточнить деталі та узгодить консультацію. Сайт, контакт і звіт уже збережені.`;
 }else if(stage==='closed')text='✅ Повідомлення цієї серії зупинено. Ваші PDF-звіти залишаються в чаті.';
 if(reminder){
  const reminders={
   service:'🔎 Яку одну послугу перевірити детальніше?\n\nПокажемо, чи рекомендують вас AI за запитами цієї послуги, кого радять замість вас і які дії варто розглянути. Оберіть напрям нижче або впишіть свій.',
   custom:'✍️ Залишився один крок: напишіть назву послуги чи напряму.\n\nПісля відповіді запустимо перевірку у чотирьох AI-системах і надішлемо PDF із конкурентами та планом дій. Повторно вводити сайт і контакт не потрібно.',
   need:'💬 Що зараз важливіше для вашого бізнесу?\n\nОберіть тему нижче — передамо менеджеру саме вашу задачу разом зі звітом. Це допоможе підготувати предметну розмову без повторного збору даних.',
   needfree:'✍️ Напишіть вашу задачу або запитання одним повідомленням.\n\nПередамо його менеджеру разом зі звітом: він знатиме контекст і зможе обговорити конкретні наступні кроки.'};
  text=reminders[stage]||text;
 }
 const fm='https://fm.sendpul.se/911733bad820ff33b9a9ebba2d4a2ffe9513477/KPI%20Forecast/';
 const imageUrl=image==='forecast'?fm+'report.jpg':image==='chatgpt'?`${base}/geo-assets/chatgpt-ads-v2.jpg`:`${base}/geo-assets/${image}.jpg`;
 let caption='';for(const ch of text){const part=escape(ch);if(caption.length+part.length>1010)break;caption+=part;}
 const uiStage=stage==='service'&&labels.length===0?'custom':stage==='calc_open'?'forecast':stage;
 return {ok:true,geoFlowVersion:5,geoCaption:caption,geoImageUrl:imageUrl,geoStep:uiStage,geoActions:labels,geoChoiceCount:labels.length,geoAcceptsText:input,
  ...Object.fromEntries([1,2,3].map(n=>['geoChoice'+n,clean(labels.find(x=>x.choice===n)?.text||'Дочекайтеся повідомлення').slice(0,50)])),
  geoHasChoices:labels.length>0,geoRevision:session.revision,geoPageUrl:page,geoAuditUrl:page+'/audit',geoPdfUrl:page+'/audit.pdf',geoPlanUrl:page+'/plan',
  geoStopped:s.stopped?'yes':'no',geoJobStatus:job?.status||'none',geoProgress:progress,geoJobCreatedAt:job?.created_at||null,geoNotificationSent:job?.notification?.terminal===true,basicMetrics:metrics};
}
