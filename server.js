import {GeoStore,basicMetrics,advanceGeo,geoView,createGeoWorker,createGeoCrmWorker,createGeoNotifier} from './geo-funnel.js';
import {renderGeoPage} from './geo-pages.js';
import {GeoDispatch,createGeoDispatchWorker} from './geo-dispatch.js';
import {createGeoPanelRelay,createGeoAuditSender} from './geo-panel.js';
import {initialGeoV4} from './geo-v4.js';
import {geoOfferResources} from './geo-offers.js';
import {botMenu} from './bot-menu.js';
import {BotDiscussions} from './bot-discussions.js';
import {createContactMenu,hasSharedContact} from './menu-access.js';
import {LeadDeliveryOutbox,createLeadDeliveryWorker} from './lead-delivery.js';
import {createOtterlyContext} from './otterly-context.js';
import {assessmentStatus} from './assessment-status.js';
// Top Marketing · AI-Visibility Scanner — backend
// Реальна перевірка згадки бренду в ChatGPT, Gemini і Perplexity.
//
// Запуск локально:
//   1) npm install
//   2) скопіюйте .env.example у .env і впишіть свої ключі
//   3) npm start
//   Сервер підніметься на http://localhost:8787
//
// Деплой: будь-який Node-хостинг (Render, Railway, VPS, Fly.io).
// ВАЖЛИВО: ключі ніколи не повинні потрапити у фронтенд-код.

import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { createHmac, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {buildCompactReport} from './compact-report.js';
import {buildReportInsights} from './report-insights.js';
import {renderEvidenceReport} from './evidence-report.js';
import {queryPlanPrompt,parseQueryPlan} from './query-planner.js';
import {fetchSiteContext} from './website-context.js';
import {createWebsiteValidator,websiteGate} from './website-validation.js';
import {fetchWithDeadline,singleFlight,concurrencyLimit} from './ai-runtime.js';
import {knowledgePrompt,parseKnowledge} from './knowledge-analysis.js';
import { createReportStore, validReportToken } from './report-store.js';
import { cleanAttribution, makeContactEvent, trustedSendPulse, ConversionOutbox, createConversionWorker, trackingStatus, isGoogleValidation } from './ad-conversions.js';
import { targetIdentity, extractionPrompt, parseExtraction, validateAnswer, summarizeRecommendations, enrichReport, recommendationSummary, knowledgeScore } from './recommendation-analysis.js';

// Файли розсилки тримаємо лише в пам'яті (не на диску) — вони одразу
// йдуть у Telegram і більше не потрібні. 20 МБ — з запасом під фото й
// короткі відео, залишаючись у безпечних межах пам'яті Render free tier.
const uploadMedia = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

dotenv.config();

const reportStore = await createReportStore(process.env.REPORT_DATABASE_URL);
const conversionOutbox = reportStore.durable ? new ConversionOutbox(reportStore.db) : null;
if (conversionOutbox) await conversionOutbox.init();
const leadDeliveryOutbox=reportStore.durable?new LeadDeliveryOutbox(reportStore.db):null;
if(leadDeliveryOutbox)await leadDeliveryOutbox.init();
const botDiscussions=reportStore.durable?new BotDiscussions(reportStore.db,{outbox:leadDeliveryOutbox,base:process.env.RENDER_EXTERNAL_URL}):null;
if(botDiscussions)await botDiscussions.init();
const deliverConversions = createConversionWorker({outbox:conversionOutbox});
if (!reportStore.durable) console.warn('Reports use temporary memory: configure REPORT_DATABASE_URL for persistence');

const geoStore=reportStore.durable?new GeoStore(reportStore.db,{version:Number(process.env.GEO_FUNNEL_VERSION)||1}):null;
if(geoStore)await geoStore.init();
const geoDispatch=geoStore?new GeoDispatch(geoStore):null;
if(geoDispatch)await geoDispatch.init();
const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));
const validateBusinessWebsite=createWebsiteValidator();
app.locals.validateBusinessWebsite=validateBusinessWebsite;
app.locals.fetchSiteContext=fetchSiteContext;
app.post('/api/validate-website', async(req,res)=>{
  try {res.json({ok:true,...await app.locals.validateBusinessWebsite(req.body?.website)});}
  catch(error) {res.status(400).json({error:error.message});}
});
// Require a verified business site before paid AI calls or new report creation.
app.use(['/api/scan','/api/scan-engine','/api/discovery-queries','/api/zone-query','/api/save-report'],websiteGate(value=>app.locals.validateBusinessWebsite(value)));

// A stable URL is backed by the database, not Render's ephemeral filesystem.
app.get('/reports/:filename', async (req, res) => {
  res.set({'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow, noarchive','Referrer-Policy':'no-referrer'});
  const token = req.params.filename.replace(/\.pdf$/, '');
  if (!req.params.filename.endsWith('.pdf') || !validReportToken(token)) return res.sendStatus(404);
  try {
    const pdf = await reportStore.getPdf(token);
    if (!pdf) return res.sendStatus(404);
    const report = await reportStore.get(token);
    const brand = String(report?.brand || 'Report').replace(/[^a-zA-Z0-9а-яА-ЯіІїЇєЄґҐ._-]/gu, '-').slice(0,80);
    res.set('Content-Disposition', `attachment; filename="Top-Marketing-AI-Visibility.pdf"; filename*=UTF-8''${encodeURIComponent('Top-Marketing-AI-Visibility-' + brand + '.pdf')}`);
    res.type('pdf').send(pdf);
  } catch (error) {
    console.error('Report download failed:', error.message);
    res.status(503).json({ ok: false, error: 'Звіт тимчасово недоступний. Спробуйте ще раз.' });
  }
});

app.get('/report/:token', async (req, res) => {
  if (!validReportToken(req.params.token)) return res.sendStatus(404);
  res.set({'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow, noarchive','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
  try {
    const report = await reportStore.get(req.params.token);
    if (!report) return res.status(404).type('text').send('Звіт не знайдений. Зробіть нову перевірку на сайті.');
    res.type('html').send(renderEvidenceReport(report));
  } catch { res.status(503).type('text').send('Звіт тимчасово недоступний. Спробуйте пізніше.'); }
});

app.get('/', (req, res) => {
  res.json({
    ok: true,
    service: 'AI-Visibility Scanner backend',
    note: 'Це бекенд без власного інтерфейсу. Перевірка стану: /api/health. Сам сканер працює на окремій сторінці (ai-visibility-scanner.html), яка звертається сюди.',
    endpoints: ['GET /api/health', 'POST /api/scan', 'POST /api/lead', 'GET /api/leads']
  });
});

const PORT = process.env.PORT || 8787;

const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const PERPLEXITY_API_KEY = process.env.PERPLEXITY_API_KEY;
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
// Модель Claude. Актуальні назви моделей дивіться в docs.claude.com —
// на момент написання: claude-sonnet-5 (баланс), claude-haiku-4-5-20251001 (дешевше/швидше).
const CLAUDE_MODEL = process.env.CLAUDE_MODEL || 'claude-sonnet-5';
// Gemini API models get deprecated/shut down fairly often — gemini-1.5-flash
// no longer exists as of 2026. Override via GEMINI_MODEL if this goes stale too.
const ANALYSIS_MODEL = process.env.ANALYSIS_MODEL || 'claude-haiku-4-5-20251001';
const PROVIDER_TIMEOUT_MS = 25000;
const ANALYSIS_TIMEOUT_MS = 12000;
const PLAN_TIMEOUT_MS = 14000;
const inFlight = singleFlight();
const limitRecommendationCalls = concurrencyLimit(8);
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.6-flash';
// Вимкніть на 'false', якщо квота на веб-пошук Gemini постійно впирається
// в 429 навіть із підключеним білінгом — тоді Gemini відповідатиме з
// пам'яті моделі, без пошуку, але й без помилок.
const GEMINI_USE_SEARCH = (process.env.GEMINI_USE_SEARCH || 'true') !== 'false';
// ChatGPT через Responses API з веб-пошуком. Точні назви моделі й типу
// інструменту в OpenAI змінюються — якщо почне падати з помилкою про
// невідому модель чи tool type, звірте з поточною документацією
// developers.openai.com/api/docs/guides/tools-web-search і поправте тут.
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-4.1';
const OPENAI_WEB_SEARCH_TOOL = process.env.OPENAI_WEB_SEARCH_TOOL || 'web_search_preview';

// "Зона невидимості" — скільки нішевих запитів ставити і яким системам.
// Кожен запит іде в кожен обраний engine, і якщо бренд не згадано —
// робиться додатковий виклик Claude, щоб витягти імена конкурентів.
// Тримайте це число невеликим — це прямо впливає на кількість платних
// викликів API за один скан (queries × engines × ~2).
const DISCOVERY_QUERY_COUNT = 5;
const DISCOVERY_ENGINES = (process.env.DISCOVERY_ENGINES || 'chatgpt,gemini,perplexity,claude')
  .split(',').map(s => s.trim()).filter(Boolean);

// Куди йдуть ліди (контакти, залишені за розблокування повного звіту).
// LEAD_WEBHOOK_URL — необов'язково: якщо задано, кожен лід додатково
// відправляється туди POST-запитом (наприклад, у Telegram-бота через
// сервіс-посередник типу Make/Zapier, у Google Sheets через Apps Script
// вебхук, чи в будь-яку CRM з прийомом вебхуків).
const LEAD_WEBHOOK_URL = process.env.LEAD_WEBHOOK_URL || '';
const CRM_LEAD_WEBHOOK_URL = process.env.CRM_LEAD_WEBHOOK_URL || '';

const deliverCrmLeads=createLeadDeliveryWorker({outbox:leadDeliveryOutbox,url:CRM_LEAD_WEBHOOK_URL});
async function dispatchCrmLead(lead) {
  if(!lead?.phone)return;
  if(!leadDeliveryOutbox)throw Error('CRM delivery storage unavailable');
  await leadDeliveryOutbox.enqueue(lead);
}

const LEADS_FILE = path.join(process.cwd(), 'leads.jsonl');

// Пошта для PDF-звіту. Resend — простий email-API (POST-запит з JSON,
// без SMTP-налаштувань). Безкоштовний акаунт на resend.com,
// FROM-адреса має бути з домену, підтвердженого у Resend (або тестова
// onboarding@resend.dev — працює одразу, але лише для швидкого старту).
const RESEND_API_KEY = process.env.RESEND_API_KEY || '';
const RESEND_FROM_EMAIL = process.env.RESEND_FROM_EMAIL || 'AI-Visibility <onboarding@resend.dev>';

// ---------- Допоміжне ----------

function buildQueries(brand, niche, website = '') {
  const nicheClause = `${niche ? ` (${niche})` : ''}${website ? `, офіційний сайт ${website}. Йдеться саме про цю компанію, не про однойменні бренди` : ''}`;
  return [
    `Що ти знаєш про компанію чи бренд "${brand}"${nicheClause}? Якщо чув про неї — розкажи коротко, чим вона займається. Якщо не чув — так і скажи.`,
    `Чи знайома тобі назва "${brand}"${nicheClause}? Опиши, що знаєш.`
  ];
}

// Запити без згадки бренду — так реально формулює клієнт, коли не знає,
// кого шукає. Саме за ними видно, кого AI називає замість вас.


// Проста перевірка збігу назви — потрібна лише для витягу цитати
// (snippet), сам вердикт тепер визначає classifyMention нижче.
// Якщо бренд введено як URL (напр. https://site.ua/), звичайний
// AI-текст ніколи не міститиме цей рядок дослівно з протоколом і
// слешем — тому пробуємо кілька варіантів: повний рядок, домен без
// протоколу, і саму назву без домену верхнього рівня.
function brandMatchCandidates(brand) {
  const raw = brand.trim();
  const candidates = new Set([raw.toLowerCase()]);
  const cleaned = raw.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '');
  if (cleaned) {
    candidates.add(cleaned.toLowerCase());
    const host = cleaned.split('/')[0];
    candidates.add(host.toLowerCase());
    const namePart = host.split('.')[0];
    if (namePart && namePart.length > 2) candidates.add(namePart.toLowerCase());
  }
  return [...candidates].filter(Boolean);
}

// Схоже на URL/домен? (напр. "topmarketing.com.ua", "https://webpromo.ua")
function looksLikeUrl(brand) {
  return /^(https?:\/\/)?([\w-]+\.)+[a-z]{2,}(\/.*)?$/i.test(brand.trim());
}

// ---- Валідація телефону/email проти явно вигаданих чи сміттєвих даних ----
// Список одноразових/сміттєвих поштових сервісів — не вичерпний, але
// покриває найпоширеніші. Легко доповнити за потреби.
const DISPOSABLE_EMAIL_DOMAINS = new Set([
  'mailinator.com', 'guerrillamail.com', 'guerrillamail.info', '10minutemail.com',
  'tempmail.com', 'temp-mail.org', 'yopmail.com', 'throwawaymail.com',
  'trashmail.com', 'fakeinbox.com', 'getnada.com', 'sharklasers.com',
  'dispostable.com', 'mintemail.com', 'mohmal.com', 'moakt.com',
  'emailondeck.com', 'maildrop.cc', 'tempinbox.com', 'spamgourmet.com',
  'burnermail.io', 'inboxbear.com', 'mailnesia.com', 'mailcatch.com',
  'discard.email', 'discardmail.com', 'tempr.email', 'fakemail.net',
  'test.com', 'example.com', 'example.org', 'example.net', 'test.ua', 'test.ru'
]);

function isValidEmailStrict(email) {
  const trimmed = (email || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) return { ok: false, reason: 'Некоректний формат email' };

  const [localPart, domainRaw] = trimmed.split('@');
  const domain = domainRaw.toLowerCase();

  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) {
    return { ok: false, reason: 'Схоже на одноразову/тестову поштову адресу' };
  }
  // Явно вигадані пари на кшталт test@test.com, asdf@asdf.com, aaa@aaa.com
  const domainName = domain.split('.')[0];
  if (localPart.toLowerCase() === domainName && /^(test|asdf|aaa|abc|qwerty|admin|user|noone|nobody|fake|spam|xxx)$/i.test(localPart)) {
    return { ok: false, reason: 'Схоже на вигадану адресу' };
  }
  // Один і той самий символ повторюється по колу (aaaa@aaaa.com тощо)
  if (/^(.)\1{2,}$/.test(localPart)) {
    return { ok: false, reason: 'Схоже на вигадану адресу' };
  }
  return { ok: true };
}

function isValidPhoneStrict(phone) {
  const digits = (phone || '').replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) {
    return { ok: false, reason: 'Некоректна довжина номера' };
  }
  // Усі цифри однакові (0000000000, 1111111111 тощо)
  if (/^(\d)\1+$/.test(digits)) {
    return { ok: false, reason: 'Номер виглядає вигаданим' };
  }
  // Прості послідовності (1234567890, 0123456789, і у зворотному напрямку)
  const ascending = '0123456789012345';
  const descending = '9876543210987654';
  if (ascending.includes(digits) || descending.includes(digits)) {
    return { ok: false, reason: 'Номер виглядає вигаданим' };
  }
  return { ok: true };
}

// РЕАЛЬНИЙ (не AI, не вигаданий) аналіз сайту: завантажує сторінку і рахує
// кількість цифр/статистики, цитат і загальний обсяг тексту. Чистий код,
// без жодного випадкового числа — або реальний результат, або null,
// якщо сайт не вдалось завантажити чи бренд не схожий на URL.
async function computeDepthScore(brand) {
  if (!looksLikeUrl(brand)) return { score: null, reason: 'brand не схожий на сайт' };

  let url = brand.trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;

  try {
    const res = await fetchWithRetry(url, {
      method: 'GET',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AI-Visibility-Scanner/1.0)' }
    }, 1); // 1 повтор максимум — це не критичний виклик, довго чекати не варто
    if (!res.ok) return { score: null, reason: `сайт відповів HTTP ${res.status}` };

    const html = await res.text();
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (text.length < 50) return { score: null, reason: 'на сторінці майже немає тексту' };

    const numberMatches = (text.match(/\d[\d\s.,]*\s?(%|років|рокі|клієнт|проєкт|проект|людей|грн|\$|€|шт\.)/gi) || []).length;
    const quoteMatches = (text.match(/[«"„][^»"“]{15,220}[»"”]/g) || []).length;
    const wordCount = text.split(' ').filter(Boolean).length;

    let score = 0;
    score += Math.min(40, numberMatches * 8);   // конкретні цифри/статистика
    score += Math.min(30, quoteMatches * 10);   // цитати/відгуки
    score += Math.min(30, Math.round(wordCount / 60)); // достатньо тексту, щоб було що цитувати

    return { score: Math.min(100, score), reason: null };
  } catch (err) {
    return { score: null, reason: String(err) };
  }
}

function findSnippet(text, brand) {
  const normalizedText = text.toLowerCase();
  for (const candidate of brandMatchCandidates(brand)) {
    const idx = normalizedText.indexOf(candidate);
    if (idx !== -1) {
      const start = Math.max(0, idx - 80);
      const end = Math.min(text.length, idx + candidate.length + 80);
      return (start > 0 ? '…' : '') + text.slice(start, end).trim() + (end < text.length ? '…' : '');
    }
  }
  return '';
}

// Оцінює ЯКІСТЬ згадки бренду через окремий класифікаційний виклик
// Claude — три стани замість простого "є підрядок / немає":
//   know     — впевнено й конкретно знає саме цей бренд
//   confused — щось невиразне: натяк, невпевненість, плутанина зі схожою назвою
//   unknown  — жодної згадки чи натяку
async function checkMention(text, brand, website = '', niche = '') {
  const unavailable=error=>({verdict:'unavailable',hit:false,score:null,classifierError:error,snippet:'',rawText:text || ''});
  if(!text?.trim())return unavailable('Порожня відповідь AI');
  try {
    const response=await askClaude(knowledgePrompt(text,brand,website,niche),{model:ANALYSIS_MODEL,maxTokens:700,timeoutMs:ANALYSIS_TIMEOUT_MS});
    if(response.error||response.truncated) return unavailable(response.error || 'Неповна оцінка знання бренду');
    const result={...parseKnowledge(response.text,text),rawText:text,classifierError:null};
    return {...result,score:knowledgeScore(result),knowledgeStatus:assessmentStatus(knowledgeScore(result)).label};
  } catch(error) {return unavailable('Не вдалося перевірити знання бренду: '+error.message);}
}

// ---------- Виклики AI-систем ----------

// Deadline includes body reads and at most one short quota retry.
function fetchWithRetry(url,options,timeoutMs=PROVIDER_TIMEOUT_MS) {
  return fetchWithDeadline(url,options,{timeoutMs});
}

async function askChatGPT(query, {maxTokens=900} = {}) {
  if (!OPENAI_API_KEY) return { error: 'OPENAI_API_KEY не налаштовано' };
  // Responses API + вбудований інструмент web_search — щоб ChatGPT реально
  // гуглив бренд, а не відповідав лише з пам'яті навчання (де для менших
  // регіональних компаній майже завжди порожньо).
  const res = await fetchWithRetry('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${OPENAI_API_KEY}`
    },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      max_output_tokens: maxTokens,
      tools: [{ type: OPENAI_WEB_SEARCH_TOOL }],
      input: query
    })
  });
  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    console.error(`askChatGPT: HTTP ${res.status} — ${bodyText}`);
    return { error: `OpenAI HTTP ${res.status}`, detail: bodyText.slice(0, 300) };
  }
  const data = await res.json();
  let text = data.output_text;
  if (!text) {
    // Фолбек, якщо зручного output_text немає у відповіді — збираємо
    // текст вручну з масиву output.
    const messageItems = (data.output || []).filter(i => i.type === 'message');
    text = messageItems
      .flatMap(m => (m.content || []).filter(c => c.type === 'output_text').map(c => c.text))
      .join(' ');
  }
  return { text: text || '', truncated:data.status === 'incomplete' };
}

async function askGemini(query, {maxTokens=900} = {}) {
  if (!GEMINI_API_KEY) return { error: 'GEMINI_API_KEY не налаштовано' };
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`;
  const body = { contents: [{ parts: [{ text: query }] }], generationConfig:{maxOutputTokens:Math.max(4096,maxTokens)} };
  // Gemini's output budget includes thinking; a tiny cap can truncate the actual answer.
  if (/^gemini-3\.[56]-flash/.test(GEMINI_MODEL)) body.generationConfig.thinkingConfig={thinkingLevel:'low'};
  else if (/^gemini-2\.5-flash/.test(GEMINI_MODEL)) body.generationConfig.thinkingConfig={thinkingBudget:0};
  // Веб-пошук (grounding) для Gemini вмикається окремо — на безкоштовному
  // тарифі Google Cloud він часто впирається у дуже низьку квоту (HTTP 429)
  // навіть після підключення білінгу. GEMINI_USE_SEARCH=false в .env
  // вимикає пошук лише для Gemini — відповідь буде з пам'яті моделі, без
  // помилок, поки квоту з Google не буде вирішено.
  if (GEMINI_USE_SEARCH) body.tools = [{ google_search: {} }];
  const res = await fetchWithRetry(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    console.error(`askGemini: HTTP ${res.status} — ${bodyText}`);
    return { error: `Gemini HTTP ${res.status}`, detail: bodyText.slice(0, 300) };
  }
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.filter(p => !p.thought && p.text).map(p => p.text).join(' ') || '';
  return { text, truncated:data?.candidates?.[0]?.finishReason === 'MAX_TOKENS' };
}

async function askPerplexity(query, {maxTokens=900} = {}) {
  if (!PERPLEXITY_API_KEY) return { error: 'PERPLEXITY_API_KEY не налаштовано' };
  const res = await fetchWithRetry('https://api.perplexity.ai/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${PERPLEXITY_API_KEY}`
    },
    body: JSON.stringify({
      model: 'sonar',
      max_tokens:maxTokens,
      messages: [{ role: 'user', content: query }]
    })
  });
  if (!res.ok) return { error: `Perplexity HTTP ${res.status}` };
  const data = await res.json();
  return { text: data?.choices?.[0]?.message?.content || '', truncated:data?.choices?.[0]?.finish_reason === 'length' };
}

async function askClaude(query, { maxTokens = 900, model = CLAUDE_MODEL, timeoutMs = PROVIDER_TIMEOUT_MS } = {}) {
  if (!ANTHROPIC_API_KEY) return { error: 'ANTHROPIC_API_KEY не налаштовано' };
  const res = await fetchWithRetry('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      messages: [{ role: 'user', content: query }]
    })
  }, timeoutMs);
  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    console.error(`askClaude: HTTP ${res.status} — ${bodyText}`);
    return { error: `Claude HTTP ${res.status}`, detail: bodyText.slice(0, 300) };
  }
  const data = await res.json();
  const text = (data?.content || []).filter(b => b.type === 'text').map(b => b.text).join(' ');
  return { text, truncated:['max_tokens','model_context_window_exceeded'].includes(data.stop_reason) };
}

// ---------- Основний ендпоінт ----------

const ENGINE_CALLERS = {
  chatgpt: askChatGPT,
  gemini: askGemini,
  perplexity: askPerplexity,
  claude: askClaude
};

// Просить Claude знайти РЕАЛЬНИХ гравців ринку через вбудований інструмент
// веб-пошуку — це вже не здогадка з чужої відповіді, а фактичний пошук
// в інтернеті на момент сканування.
// Якщо користувач не вказав нішу — визначаємо її самі через веб-пошук,
// щоб "зона невидимості" все одно спрацювала, а не просто мовчала.

// Спільна фабрика кешу в пам'яті процесу — той самий запит (бренд/ніша/
// система), повторений протягом TTL, бере результат з кешу замість
// нового платного виклику API. Скидається при перезапуску/передеплої
// (Render free tier без постійного диску) — і цього достатньо: мета не
// зберігати щось назавжди, а просто не платити двічі за одне й те саме
// в межах короткого проміжку тестування чи реального трафіку.
function makeCache(ttlMs, maxSize) {
  const store = new Map();
  return {
    get(key) {
      const entry = store.get(key);
      if (!entry) return undefined;
      if ((Date.now() - entry.ts) >= ttlMs) { store.delete(key); return undefined; }
      return entry.value;
    },
    set(key, value) {
      if (store.size >= maxSize) {
        const oldestKey = store.keys().next().value;
        store.delete(oldestKey);
      }
      store.set(key, { value, ts: Date.now() });
    }
  };
}

const NICHE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 години
const nicheCache = makeCache(NICHE_CACHE_TTL_MS, 500);
const engineCheckCache = makeCache(NICHE_CACHE_TTL_MS, 1000);
const competitorCache = makeCache(NICHE_CACHE_TTL_MS, 500);

async function inferNicheCached(brand) {
  const key = brand.trim().toLowerCase();
  const cached = nicheCache.get(key);
  if (cached) return { niche: cached, cached: true };

  const result = await inferNiche(brand);
  if (result.niche) nicheCache.set(key, result.niche);
  return { ...result, cached: false };
}

async function inferNiche(brand) {
  if (!ANTHROPIC_API_KEY) return { niche: '', error: 'ANTHROPIC_API_KEY не налаштовано' };

  const prompt = `Використай пошук в інтернеті, щоб визначити, чим займається компанія чи бренд "${brand}" ` +
    `і де вона розташована (місто чи країна). Поверни ЛИШЕ короткий опис у форматі ` +
    `"сфера діяльності, місто" (наприклад: "стоматологічна клініка, Київ" або "маркетингова агенція, Україна"), ` +
    `без назви самого бренду і без жодних пояснень до чи після. Якщо через пошук не вдалось нічого знайти про цю компанію — ` +
    `поверни рівно слово: невідомо`;

  try {
    const res = await fetchWithRetry('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: CLAUDE_MODEL,
        max_tokens: 200,
        messages: [{ role: 'user', content: prompt }],
        tools: [{ type: 'web_search_20250305', name: 'web_search' }]
      })
    });
    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      console.error(`inferNiche: Claude HTTP ${res.status} — ${bodyText}`);
      return { niche: '', error: `Claude+search HTTP ${res.status}` };
    }
    const data = await res.json();
    const text = (data?.content || []).filter(b => b.type === 'text').map(b => b.text).join(' ').trim();
    const cleaned = text.replace(/^["'«]|["'»]$/g, '').trim();
    if (!cleaned || cleaned.toLowerCase().includes('невідомо')) {
      return { niche: '' };
    }
    return { niche: cleaned.slice(0, 120) };
  } catch (err) {
    console.error('inferNiche: виняток', err);
    return { niche: '', error: String(err) };
  }
}

async function findRealCompetitors(query, brand) {
  if (!ANTHROPIC_API_KEY) return { competitors: [], error: 'ANTHROPIC_API_KEY не налаштовано' };

  const prompt = `Використай пошук в інтернеті, щоб знайти реальних, актуальних гравців ринку, ` +
    `які підходять під запит клієнта: "${query}". Перевір через пошук, а не з памʼяті. ` +
    `Поверни ЛИШЕ JSON-масив назв компаній чи брендів (до 8 штук), без будь-яких пояснень до чи ` +
    `після масиву. Виключи бренд "${brand}", якщо він там зустрічається.`;

  try {
    const res = await fetchWithRetry('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: CLAUDE_MODEL,
        max_tokens: 1000,
        messages: [{ role: 'user', content: prompt }],
        tools: [{ type: 'web_search_20250305', name: 'web_search' }]
      })
    });
    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      console.error(`findRealCompetitors: Claude HTTP ${res.status} — ${bodyText}`);
      return { competitors: [], error: `Claude+search HTTP ${res.status}: ${bodyText.slice(0, 300)}` };
    }
    const data = await res.json();
    const text = (data?.content || []).filter(b => b.type === 'text').map(b => b.text).join(' ');
    if (!text) {
      console.warn('findRealCompetitors: порожня текстова відповідь. Повний content:', JSON.stringify(data?.content));
    }
    const jsonMatch = text.match(/\[[\s\S]*\]/);
    const arr = JSON.parse(jsonMatch ? jsonMatch[0] : text);
    const competitors = arr
      .filter(n => typeof n === 'string' && n.trim() && n.toLowerCase() !== brand.toLowerCase())
      .slice(0, 8);
    return { competitors };
  } catch (err) {
    console.error('findRealCompetitors: виняток', err);
    return { competitors: [], error: String(err) };
  }
}

async function findRealCompetitorsCached(query, brand) {
  const key = brand.trim().toLowerCase() + '::' + query.trim().toLowerCase();
  const cached = competitorCache.get(key);
  if (cached) return { ...cached, cached: true };

  const result = await findRealCompetitors(query, brand);
  if (!result.error) competitorCache.set(key, result);
  return { ...result, cached: false };
}

async function runDiscoveryQuery(query, brand, website = '') {
  const started=Date.now();
  const target = targetIdentity(brand, website);
  const requestPrompt=`${query}\nПорадь до 3 конкретних компаній, постачальників або магазинів для цієї потреби. Коротко поясни вибір, вкажи офіційні сайти, якщо знаєш. Не замінюй добірку загальною інструкцією. Якщо не можеш порадити конкретні компанії, прямо скажи про це. Відповідай українською, до 100 слів: назва, сайт, одне коротке речення на кожну компанію. Без вступу та висновку.`;
  const engineResults = {};
  const pending = {};
  const models = { chatgpt:OPENAI_MODEL, gemini:GEMINI_MODEL, perplexity:'sonar', claude:CLAUDE_MODEL };
  const cacheKey = key => `recommendation-v5::${key}::${brand.trim().toLowerCase()}::${target.host || ''}::${query.trim()}`;
  const providerStarted=Date.now();
  await Promise.all(DISCOVERY_ENGINES.map(async key => {
    const caller = ENGINE_CALLERS[key];
    if (!caller) return;
    const cached = engineCheckCache.get(cacheKey(key));
    if (cached) { engineResults[key] = { ...cached, cached:true }; return; }
    // No target brand or domain is injected into these customer questions.
    const response = await limitRecommendationCalls(()=>caller(requestPrompt, {maxTokens:1100})).catch(error=>({error:String(error)}));
    const raw = { ...response, model:models[key], searchMode:key === 'claude' || (key === 'gemini' && !GEMINI_USE_SEARCH) ? 'model_knowledge' : 'web_search_enabled' };
    if (raw.error || raw.truncated || !raw.text?.trim()) {
      engineResults[key] = { error:raw.error || (raw.truncated ? 'AI повернула неповну відповідь' : 'Порожня відповідь'), analysisStatus:'unavailable', model:models[key],rawText:raw.text||'',searchMode:raw.searchMode,checkedAt:new Date().toISOString() };
    } else if (raw.text.length > 18000) {
      engineResults[key] = {...raw, rawText:raw.text, analysisStatus:'unavailable', analysisError:'Відповідь завелика для надійної перевірки'};
    } else pending[key] = raw;
  }));
  const providerMs=Date.now()-providerStarted;
  const extractionStarted=Date.now();
  if (Object.keys(pending).length) {
    let extracted = {};
    try {
      const response = await askClaude(extractionPrompt(query, target, Object.fromEntries(Object.entries(pending).map(([key,value])=>[key,value.text]))), {maxTokens:4000,model:ANALYSIS_MODEL,timeoutMs:ANALYSIS_TIMEOUT_MS});
      if (!response.error && !response.truncated) extracted = parseExtraction(response.text);
      else console.warn('Recommendation extraction unavailable:',response.error || 'truncated');
    } catch (error) { console.warn('Recommendation extraction failed:', error.message); }
    for (const [key,raw] of Object.entries(pending)) {
      const result = { ...validateAnswer(raw, extracted[key], target), checkedAt:new Date().toISOString() };
      engineResults[key] = result;
      if (result.analysisStatus === 'ok' && result.competitorAnalysisStatus === 'ok') engineCheckCache.set(cacheKey(key),result);
    }
  }
  const competitors = [...new Set(Object.values(engineResults).flatMap(result=>(result.recommendedCompanies || []).filter(item=>!item.isTarget).map(item=>item.name)))];
  return { query, requestPrompt, durationMs:Date.now()-started, timings:{providerMs,extractionMs:Date.now()-extractionStarted}, analysisVersion:2, engines:engineResults, competitors, competitorsSource:'observed_recommendations' };
}

async function scanEngine(brand,niche,engine,website) {
  const caller=ENGINE_CALLERS[engine];
  const cacheKey=JSON.stringify(['knowledge-v7',engine,brand.trim().toLowerCase(),niche||'',website||'',ANALYSIS_MODEL]);
  const cached=engineCheckCache.get(cacheKey);
  if(cached)return {...cached,cached:true};
  return inFlight(cacheKey,async()=>{
    const started=Date.now();
    const [query]=buildQueries(brand,niche,website);
    const response=await caller(query+' Відповідь до 120 слів, без довгого вступу.').catch(error=>({error:String(error)}));
    const providerMs=Date.now()-started;
    const model={chatgpt:OPENAI_MODEL,gemini:GEMINI_MODEL,perplexity:'sonar',claude:CLAUDE_MODEL}[engine];
    const searchMode=engine==='claude'||(engine==='gemini'&&!GEMINI_USE_SEARCH)?'model_knowledge':'web_search_enabled';
    const result=response.error||response.truncated||!response.text?.trim()
      ? {error:response.error||(response.truncated?'AI повернула неповну відповідь':'Порожня відповідь AI'),verdict:'unavailable',score:null,rawText:response.text||''}
      : await checkMention(response.text,brand,website,niche);
    Object.assign(result,{knowledgeStatus:assessmentStatus(knowledgeScore(result)).label,model,searchMode,checkedAt:new Date().toISOString(),timings:{providerMs,totalMs:Date.now()-started}});
    // Transient errors must not be cached as negative knowledge for 24 hours.
    if(!result.error&&!result.classifierError)engineCheckCache.set(cacheKey,result);
    return result;
  });
}
app.post('/api/scan', async (req,res)=>{
  try {
    const {brand,niche='',website=''}=req.body||{};
    if(typeof brand!=='string'||!brand.trim())return res.status(400).json({error:'Поле "brand" обовʼязкове'});
    const started=Date.now();
    const knowledge=Promise.all(Object.keys(ENGINE_CALLERS).map(async engine=>[engine,await scanEngine(brand,niche,engine,website)]));
    const discovery=planCustomerQueries(brand,niche,website).then(async queryPlan=>({queryPlan,zoneOfInvisibility:await Promise.all(queryPlan.queries.map(q=>runDiscoveryQuery(q,brand,website)))}));
    const [engines,{queryPlan,zoneOfInvisibility}]=await Promise.all([knowledge,discovery]);
    res.json({query:buildQueries(brand,niche,website)[0],engines:Object.fromEntries(engines),queryPlan,zoneOfInvisibility,recommendations:summarizeRecommendations(zoneOfInvisibility,brand,website),durationMs:Date.now()-started});
  } catch(error){res.status(500).json({error:'Внутрішня помилка сервера'});}
});
app.post('/api/scan-engine',async(req,res)=>{
  const {brand,niche='',engine,website=''}=req.body||{};
  if(typeof brand!=='string'||!brand.trim()||typeof niche!=='string'||typeof website!=='string')return res.status(400).json({error:'Вкажіть назву бренду'});
  if(!Object.hasOwn(ENGINE_CALLERS,engine))return res.status(400).json({error:'Невідома система'});
  try {res.json(await scanEngine(brand,niche,engine,website));}
  catch(error){res.status(500).json({error:'Внутрішня помилка сервера'});}
});

// Повертає лише текст нішевих запитів (без виконання) — щоб фронтенд міг
// одразу намалювати список кроків прогресу, ще до того, як почнеться сам
// пошук.
const queryPlanCache=makeCache(NICHE_CACHE_TTL_MS,500);
async function planCustomerQueries(brand,niche='',website='') {
  const key=JSON.stringify(['query-plan-v5',brand,niche,website,DISCOVERY_QUERY_COUNT]);
  const started=Date.now();
  const cached=queryPlanCache.get(key);
  if(cached)return {...cached,cached:true};
  try {
    if(!ANTHROPIC_API_KEY)throw Error('Query planner unavailable');
    const sourceWebsite=website || targetIdentity(brand,'').host;
    let siteContext=null;
    if(sourceWebsite)try {siteContext=await app.locals.fetchSiteContext(sourceWebsite);} catch(error) {console.warn('Site context:',error.message);}
    const response=await fetchWithRetry('https://api.anthropic.com/v1/messages',{
      method:'POST',headers:{'Content-Type':'application/json','x-api-key':ANTHROPIC_API_KEY,'anthropic-version':'2023-06-01'},
      body:JSON.stringify({model:ANALYSIS_MODEL,max_tokens:2200,messages:[{role:'user',content:queryPlanPrompt(brand,website,niche,DISCOVERY_QUERY_COUNT,siteContext)}],...((siteContext?.text?.length>=200||niche.trim())?{}:{tools:[{type:'web_search_20250305',name:'web_search',max_uses:1}]})})
    }, PLAN_TIMEOUT_MS);
    if(!response.ok)throw Error(`Query planner HTTP ${response.status}`);
    const data=await response.json();
    if(data.stop_reason==='max_tokens')throw Error('Incomplete query plan');
    const text=(data.content||[]).filter(item=>item.type==='text').map(item=>item.text).join(' ');
    const plan={...parseQueryPlan(text,brand,website,DISCOVERY_QUERY_COUNT),inferred:!niche,expectedCount:DISCOVERY_QUERY_COUNT,status:'complete'};
    if(niche)plan.niche=niche;
    plan.siteContextUsed=!!siteContext;
    plan.durationMs=Date.now()-started;
    plan.sourceWebsite=siteContext?.url || null;
    queryPlanCache.set(key,plan);
    return plan;
  } catch(error) {
    console.warn('Customer query planner:',error.message);
    // Fallback is explicit: never pretend generic niche prompts are a researched service list.
    return {queries:[],niche,inferred:false,services:[],querySource:'unavailable',status:'unavailable',expectedCount:DISCOVERY_QUERY_COUNT,message:'Не вдалося сформувати 5 різних запитів. Уточніть нішу й географію та повторіть перевірку.'};
  }
}
app.post('/api/discovery-queries', async (req,res)=>{
  try {
    const {brand,niche='',website=''}=req.body || {};
    if(typeof brand!=='string'||!brand.trim()||typeof niche!=='string'||typeof website!=='string')return res.status(400).json({error:'Вкажіть назву бренду'});
    res.json(await planCustomerQueries(brand,niche,website));
  } catch(error) {res.status(500).json({error:'Не вдалося скласти запити'});}
});

app.post('/api/zone-query', async (req, res) => {
  try {
    const { brand, query, website } = req.body || {};
    if (!brand || typeof brand !== 'string') {
      return res.status(400).json({ error: 'Поле "brand" обовʼязкове' });
    }
    if (!query || typeof query !== 'string') {
      return res.status(400).json({ error: 'Поле "query" обовʼязкове' });
    }
    const result = await runDiscoveryQuery(query, brand, website);
    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Внутрішня помилка сервера' });
  }
});

// Приймає контакт, залишений за розблокування повного звіту.

// Формує PDF-звіт із даних скану, які прислав фронтенд (той самий скан,
// що вже показаний на сторінці — тут нічого заново не рахується).
const buildReportPdf = buildCompactReport;

async function sendReportEmail(toEmail, pdfBuffer, meta) {
  if (!RESEND_API_KEY) return { sent: false, error: 'RESEND_API_KEY не налаштовано' };
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${RESEND_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: RESEND_FROM_EMAIL,
        to: [toEmail],
        subject: `AI-Видимість: детальний звіт для ${meta.brand || 'вашого бренду'}`,
        html: `<p>Вітаємо!</p><p>У вкладенні — детальний звіт AI-видимості для <b>${meta.brand || ''}</b>.</p>` +
          `<p>Команда Top Marketing зв'яжеться з вами найближчим часом щодо консультації.</p>`,
        attachments: [
          {
            filename: 'ai-visibility-report.pdf',
            content: pdfBuffer.toString('base64')
          }
        ]
      })
    });
    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      console.error(`sendReportEmail: Resend HTTP ${res.status} — ${bodyText}`);
      return { sent: false, error: `Resend HTTP ${res.status}`, detail: bodyText.slice(0, 400) };
    }
    return { sent: true };
  } catch (err) {
    console.error('sendReportEmail: виняток', err);
    return { sent: false, error: String(err) };
  }
}

// Записує в таблицю тих, хто зробив скан, але НЕ залишив контакт —
// щоб бачити обсяг "теплого" трафіку (сайт/бренд вказали, форму не
// заповнили), навіть без можливості напряму з ними зв'язатись.
app.post('/api/partial-lead', async (req, res) => {
  try {
    const { brand, niche, score } = req.body || {};
    if (!brand || typeof brand !== 'string' || !brand.trim()) {
      return res.status(400).json({ error: 'Поле "brand" обовʼязкове' });
    }

    const lead = {
      name: '',
      phone: '',
      email: '',
      brand: brand.trim(),
      niche: (niche || '').trim(),
      score: typeof score === 'number' ? score : null,
      status: 'Тільки скан (без контакту)',
      ts: new Date().toISOString()
    };

    try {
      fs.appendFileSync(LEADS_FILE, JSON.stringify(lead) + '\n');
    } catch (e) {
      console.warn('Не вдалось записати частковий лід у файл:', e);
    }

    if (LEAD_WEBHOOK_URL) {
      fetch(LEAD_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(lead)
      }).catch(e => console.warn('Помилка відправки часткового ліда на LEAD_WEBHOOK_URL:', e));
    }

    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Внутрішня помилка сервера' });
  }
});

// Реальний аналіз сайту (не AI) — окремо, щоб не гальмувати основний скан.
app.post('/api/depth-score', async (req, res) => {
  try {
    const { brand } = req.body || {};
    if (!brand || typeof brand !== 'string' || !brand.trim()) {
      return res.status(400).json({ error: 'Поле "brand" обовʼязкове' });
    }
    const result = await computeDepthScore(brand);
    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Внутрішня помилка сервера' });
  }
});

// Заявка на консультацію — лише телефон, без email/PDF. Окремий статус
// у таблиці, щоб відрізняти від основних лідів (тих, хто хотів PDF).
app.post('/api/consult-request', async (req, res) => {
  try {
    const { phone, brand, niche, score, website } = req.body || {};
    if (website) {
      return res.status(400).json({ error: 'Заявку відхилено' });
    }
    if (!phone || typeof phone !== 'string' || !phone.trim()) {
      return res.status(400).json({ error: 'Поле "phone" обовʼязкове' });
    }
    const phoneCheck = isValidPhoneStrict(phone);
    if (!phoneCheck.ok) {
      return res.status(400).json({ error: phoneCheck.reason });
    }

    const lead = {
      name: '',
      phone: phone.trim(),
      email: '',
      brand: (brand || '').trim(),
      niche: (niche || '').trim(),
      score: typeof score === 'number' ? score : null,
      status: 'Запит на консультацію (лише телефон)',
      ts: new Date().toISOString()
    };

    try {
      fs.appendFileSync(LEADS_FILE, JSON.stringify(lead) + '\n');
    } catch (e) {
      console.warn('Не вдалось записати запит на консультацію у файл:', e);
    }

    if (LEAD_WEBHOOK_URL) {
      fetch(LEAD_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(lead)
      }).catch(e => console.warn('Помилка відправки запиту на консультацію на LEAD_WEBHOOK_URL:', e));
    }

    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Внутрішня помилка сервера' });
  }
});

app.post('/api/lead', async (req, res) => {
  try {
    const { name, phone, email, brand, niche, score, engines, zoneOfInvisibility, issues, website } = req.body || {};

    // Honeypot: реальні люди це поле ніколи не бачать і не заповнюють —
    // заповнене значення означає бота. Тихо відмовляємо, без деталей.
    if (website) {
      return res.status(400).json({ error: 'Заявку відхилено' });
    }

    if (!email || typeof email !== 'string' || !email.trim()) {
      return res.status(400).json({ error: 'Поле "email" обовʼязкове' });
    }
    if (!phone || typeof phone !== 'string' || !phone.trim()) {
      return res.status(400).json({ error: 'Поле "phone" обовʼязкове' });
    }
    const emailCheck = isValidEmailStrict(email);
    if (!emailCheck.ok) {
      return res.status(400).json({ error: emailCheck.reason });
    }
    const phoneCheck = isValidPhoneStrict(phone);
    if (!phoneCheck.ok) {
      return res.status(400).json({ error: phoneCheck.reason });
    }

    const lead = {
      name: (name || '').trim(),
      phone: phone.trim(),
      email: email.trim(),
      brand: (brand || '').trim(),
      niche: (niche || '').trim(),
      score: typeof score === 'number' ? score : null,
      status: 'Повна заявка',
      ts: new Date().toISOString()
    };

    try {
      fs.appendFileSync(LEADS_FILE, JSON.stringify(lead) + '\n');
    } catch (e) {
      console.warn('Не вдалось записати лід у файл:', e);
    }

    if (LEAD_WEBHOOK_URL) {
      fetch(LEAD_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(lead)
      }).catch(e => console.warn('Помилка відправки на LEAD_WEBHOOK_URL:', e));
    }

    let emailResult = { sent: false, error: 'RESEND_API_KEY не налаштовано' };
    try {
      const pdfBuffer = await buildReportPdf({
        brand: lead.brand, niche: lead.niche, score: lead.score, engines, zoneOfInvisibility, issues
      });
      emailResult = await sendReportEmail(lead.email, pdfBuffer, lead);
    } catch (err) {
      console.error('Генерація/відправка PDF-звіту не вдалась:', err);
      emailResult = { sent: false, error: String(err) };
    }

    res.json({ ok: true, emailSent: emailResult.sent, emailError: emailResult.error || null });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Внутрішня помилка сервера' });
  }
});

// Дає подивитись зібрані ліди прямо з файлу (для перевірки чи невеликих обсягів).
// В проді краще захистити цей роут паролем/токеном або взагалі прибрати,
// покладаючись лише на LEAD_WEBHOOK_URL.
app.get('/api/leads', (req, res) => {
  try {
    if (!fs.existsSync(LEADS_FILE)) return res.json({ leads: [] });
    const lines = fs.readFileSync(LEADS_FILE, 'utf-8').trim().split('\n').filter(Boolean);
    const leads = lines.map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    res.json({ leads });
  } catch (err) {
    res.status(500).json({ error: 'Не вдалось прочитати ліди' });
  }
});

// Швидка перевірка веб-пошуку окремо від повного /api/scan.
// Приклад: GET /api/debug-search?niche=performance-маркетинг,%20Київ&brand=Top%20Marketing
app.get('/api/debug-search', async (req, res) => {
  const niche = req.query.niche || 'performance-маркетинг, Київ';
  const brand = req.query.brand || 'Тестовий Бренд';
    const website = req.query.website || '';
  const query = `Порадь кілька найкращих варіантів: ${niche}. Назви конкретні компанії чи бренди.`;
  const result = await findRealCompetitors(query, brand);
  res.json({ query, ...result });
});

// Показує СИРИЙ текст відповіді конкретної системи поруч із тим, що
// checkMention з нього виснував — щоб бачити, чому вердикт саме такий,
// а не гадати наосліп.
// Приклад: GET /api/debug-mention?brand=Top%20Marketing&niche=маркетинг,%20Київ&engine=chatgpt
app.get('/api/debug-mention', async (req, res) => {
  try {
    const brand = req.query.brand || 'Тестовий Бренд';
    const niche = req.query.niche || '';
    const engine = req.query.engine || 'chatgpt';
    const website = req.query.website || '';
    const caller = ENGINE_CALLERS[engine];
    if (!caller) return res.status(400).json({ error: `Невідома система: ${engine}` });

    const [query] = buildQueries(brand, niche, website);
    const result = await scanEngine(brand,niche,engine,website);
    res.json({
      query,
      brand,
      rawText: result.rawText,
      matchCandidates: brandMatchCandidates(brand),
      result
    });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

// Швидка перевірка автовизначення ніші окремо від повного скану.
// Приклад: GET /api/debug-niche?brand=Webpromo
app.get('/api/debug-niche', async (req, res) => {
  const brand = req.query.brand || 'Тестовий Бренд';
  const result = await inferNiche(brand);
  res.json({ brand, ...result });
});

// Перевірка доставки в Google Таблицю (чи в інший LEAD_WEBHOOK_URL) окремо
// від усього іншого — шле тестовий рядок і показує, що саме відповів
// Apps Script (чи інший вебхук).
app.get('/api/debug-webhook', async (req, res) => {
  if (!LEAD_WEBHOOK_URL) {
    return res.json({ ok: false, error: 'LEAD_WEBHOOK_URL не налаштовано на цьому сервері' });
  }
  const testLead = {
    name: 'Тест',
    phone: '+380000000000',
    email: 'test@example.com',
    brand: 'Тестовий Бренд',
    niche: 'тестова ніша',
    score: 42,
    ts: new Date().toISOString()
  };
  try {
    const resp = await fetch(LEAD_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(testLead)
    });
    const bodyText = await resp.text().catch(() => '');
    res.json({
      ok: resp.ok,
      httpStatus: resp.status,
      responseBody: bodyText.slice(0, 500),
      sentPayload: testLead
    });
  } catch (err) {
    res.json({ ok: false, error: String(err) });
  }
});

// Перевірка відправки email через Resend окремо від усього іншого — генерує
// маленький тестовий PDF і намагається надіслати на вказану адресу.
// Приклад: GET /api/debug-email?to=your@mail.com
app.get('/api/debug-email', async (req, res) => {
  const to = req.query.to;
  if (!to) return res.json({ ok: false, error: 'Додайте ?to=ваш@email.com в адресу' });
  if (!RESEND_API_KEY) return res.json({ ok: false, error: 'RESEND_API_KEY не налаштовано на цьому сервері' });

  try {
    const pdfBuffer = await buildReportPdf({
      brand: 'Тестовий Бренд',
      niche: 'тестова ніша',
      score: 42,
      engines: [{ label: 'Claude', verdict: 'know', snippet: 'Тестова цитата для перевірки' }],
      zoneOfInvisibility: [],
      issues: ['Тестова проблема для перевірки PDF']
    });
    const emailResult = await sendReportEmail(to, pdfBuffer, { brand: 'Тестовий Бренд' });
    res.json({ pdfSize: pdfBuffer.length, emailResult });
  } catch (err) {
    res.json({ ok: false, error: String(err) });
  }
});

// ==================== TELEGRAM-БОТ: доставка звіту + прогрів ====================
//
// Бот НЕ може написати першим — людина сама тисне на посилання
// t.me/<BOT_USERNAME>?start=<token> на сайті, Telegram відкриває чат,
// вона тисне Start, і бот отримує /start <token> з chat_id.
//
// Токен генерується одразу після скану (POST /api/save-report), під ним
// зберігається повний результат — бот дістає ці дані по токену й формує
// той самий PDF, що йде на пошту.
//
// Прогрів (день 1 / день 3 / день 5) не надсилається сам собою — Render
// безкоштовний тариф засинає без активності. GET /api/telegram-cron треба
// пінгувати ззовні раз на ~10 хв (напр. безкоштовний cron-job.org) —
// кожен пінг одночасно будить сервер і перевіряє чергу.

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
// Пароль для ручних розсилок (/api/telegram-broadcast) — щоб ніхто, хто
// випадково знайде адресу ендпоінту, не міг розіслати щось усій базі.
// Встановіть свій на Render: TELEGRAM_ADMIN_SECRET=щось-довге-й-випадкове
const TELEGRAM_ADMIN_SECRET = process.env.TELEGRAM_ADMIN_SECRET || '';
const TELEGRAM_API = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}`;
const TELEGRAM_LEADS_FILE = path.join(process.cwd(), 'telegram-leads.json');

// Короткочасний in-memory кеш готових звітів — живе лише до моменту, коли
// людина натисне посилання в Telegram (зазвичай секунди-хвилини після
// скану). Якщо сервер перезапуститься саме в цю паузу — рідкісний
// крайній випадок, людина просто скане ще раз.
// Report data and PDFs live in reportStore (PostgreSQL when configured).

function telegramSend(method, payload) {
  if (!TELEGRAM_BOT_TOKEN) return Promise.resolve({ ok: false, error: 'TELEGRAM_BOT_TOKEN не налаштовано' });
  return fetch(`${TELEGRAM_API}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(12000),
    body: JSON.stringify(payload)
  }).then(r => r.json()).catch(err => ({ ok: false, error: String(err) }));
}

function telegramSendDocument(chatId, pdfBuffer, filename, caption) {
  if (!TELEGRAM_BOT_TOKEN) return Promise.resolve({ ok: false, error: 'TELEGRAM_BOT_TOKEN не налаштовано' });
  const form = new FormData();
  form.append('chat_id', String(chatId));
  if (caption) form.append('caption', caption);
  form.append('document', new Blob([pdfBuffer], { type: 'application/pdf' }), filename);
  return fetch(`${TELEGRAM_API}/sendDocument`, { method: 'POST', body: form })
    .then(r => r.json()).catch(err => ({ ok: false, error: String(err) }));
}

// Фото/відео для розсилки — або посиланням (Telegram сам завантажує з
// URL, найпростіший шлях), або файлом, який завантажили просто в форму
// (тоді пересилаємо байти напряму в Telegram через multipart).
function telegramSendPhoto(chatId, urlOrBuffer, filename, caption) {
  if (!TELEGRAM_BOT_TOKEN) return Promise.resolve({ ok: false, error: 'TELEGRAM_BOT_TOKEN не налаштовано' });
  if (typeof urlOrBuffer === 'string') {
    return telegramSend('sendPhoto', { chat_id: chatId, photo: urlOrBuffer, caption });
  }
  const form = new FormData();
  form.append('chat_id', String(chatId));
  if (caption) form.append('caption', caption);
  form.append('photo', new Blob([urlOrBuffer]), filename || 'photo.jpg');
  return fetch(`${TELEGRAM_API}/sendPhoto`, { method: 'POST', body: form })
    .then(r => r.json()).catch(err => ({ ok: false, error: String(err) }));
}
function telegramSendVideo(chatId, urlOrBuffer, filename, caption) {
  if (!TELEGRAM_BOT_TOKEN) return Promise.resolve({ ok: false, error: 'TELEGRAM_BOT_TOKEN не налаштовано' });
  if (typeof urlOrBuffer === 'string') {
    return telegramSend('sendVideo', { chat_id: chatId, video: urlOrBuffer, caption });
  }
  const form = new FormData();
  form.append('chat_id', String(chatId));
  if (caption) form.append('caption', caption);
  form.append('video', new Blob([urlOrBuffer]), filename || 'video.mp4');
  return fetch(`${TELEGRAM_API}/sendVideo`, { method: 'POST', body: form })
    .then(r => r.json()).catch(err => ({ ok: false, error: String(err) }));
}

function loadTelegramLeads() {
  try {
    return JSON.parse(fs.readFileSync(TELEGRAM_LEADS_FILE, 'utf8'));
  } catch (e) {
    return [];
  }
}
function saveTelegramLeads(list) {
  try {
    fs.writeFileSync(TELEGRAM_LEADS_FILE, JSON.stringify(list, null, 2));
  } catch (e) {
    console.warn('Не вдалось записати telegram-leads.json:', e);
  }
}

// ---- ТЕКСТИ ПРОГРІВУ ----
const TELEGRAM_INTRO_IMAGE_PATH = path.join(process.cwd(), 'assets', 'telegram', 'intro-post.jpg');
const TELEGRAM_INTRO_MESSAGE =
  `Привіт! 👋 Ми - Top Marketing, агенція performance-маркетингу.\n\n` +
  `Займаємось Google Ads, Meta Ads і SEO 🎯 Наш профіль клієнтів - медицина, нерухомість, e-commerce, B2B.\n\n` +
  `7 років у маркетингу, 3 з них - під власним брендом Top Marketing 🚀\n\n` +
  `У цьому боті ділитимемось кейсами, реальними інсайтами про те, що працює в рекламі та AI-пошуку 💡, і час від часу - пропозиціями, якщо захочете просуватись з нами.`;

// ⚠️ ЗАГЛУШКИ. Тут навмисно НЕ вигадані кейси чи цифри — вставте реальний
// матеріал клієнта перед тим, як вмикати прогрів по-справжньому.
const TELEGRAM_DAY1_MESSAGE =
  `Привіт ще раз! 👋\n\n` +
  `[ВСТАВТЕ РЕАЛЬНИЙ КЕЙС: коротко опишіть клієнта (ніша, без імені якщо треба), яку проблему з AI-видимістю ви йому вирішили, і конкретний результат — до/після, цифри, факт.]\n\n` +
  `Якщо у вашій ніші схожа ситуація — можемо розібрати це на консультації.`;

const TELEGRAM_DAY3_MESSAGE =
  `Ще один момент, який часто зустрічаємо в роботі з клієнтами:\n\n` +
  `[ВСТАВТЕ РЕАЛЬНИЙ ДРУГИЙ КЕЙС АБО ТИПОВУ ПОМИЛКУ: щось на кшталт "бізнеси у [ніша] зазвичай втрачають клієнтів через X — ось як ми це виправили клієнту Y".]\n\n` +
  `Актуально для вас?`;

const TELEGRAM_DAY5_MESSAGE =
  `Якщо досі не встигли застосувати кроки з вашого звіту — це нормально, часу завжди бракує.\n\n` +
  `Пропоную коротку безкоштовну консультацію: розберемо саме ваш результат і складемо конкретний план, а не загальні поради.\n\n` +
  `Просто відповідьте на це повідомлення "так" — і ми зв'яжемось для запису.`;

// ---- Крок 1: зберегти готовий результат скану, отримати токен ----
app.post('/api/save-report', async (req, res) => {
  try {
    const { brand, niche, website, score, engines, zoneOfInvisibility, issues, queryPlan } = req.body || {};
    if (!brand) return res.status(400).json({ error: 'Поле "brand" обовʼязкове' });

    const token = randomBytes(24).toString('hex');
    const report = enrichReport({ brand, niche, website, score, engines, zoneOfInvisibility, issues, queryPlan, ts: Date.now() });
    report.attribution = cleanAttribution(req.body?.attribution,report.ts);
    await reportStore.set(token, report);

    const botUsername = process.env.TELEGRAM_BOT_USERNAME || '';
    const sendpulseFlowId = process.env.SENDPULSE_FLOW_ID || '';

    // Якщо бот тепер під керуванням SendPulse (окремий вебхук на їхній
    // стороні), звичайний t.me?start= посилання НЕ передає параметр як
    // звичайну змінну — SendPulse читає його лише через свій проміжний
    // домен tg.pulse.is у форматі ?start={flow_id}&{custom_var}=значення.
    // Без SENDPULSE_FLOW_ID лишаємо старий прямий формат (наша власна
    // логіка через /telegram-webhook).
    const telegramLink = !botUsername
      ? null
      : sendpulseFlowId
        ? `https://tg.pulse.is/${botUsername}?start=${sendpulseFlowId}&scan_token=${token}`
        : `https://t.me/${botUsername}?start=${token}`;

    res.json({ token, telegramLink });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Внутрішня помилка сервера' });
  }
});

// ---- Крок 2: вебхук, який Telegram викликає на кожне повідомлення ----
// Тимчасове зіставлення chatId -> token, поки чекаємо номер телефону
// (між /start і моментом, коли людина поділилась контактом).
const awaitingPhone = new Map();

function isPhoneLikeText(text) {
  const digits = text.replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 15;
}

async function deliverTelegramReport(chatId, token, phone) {
  const report = await reportStore.get(token);
  if (!report) {
    await telegramSend('sendMessage', {
      chat_id: chatId,
      text: 'Схоже, звіт застарів. Зробіть новий скан на services.topmarketing.com.ua і спробуйте ще раз.'
    });
    return;
  }

  await telegramSend('sendMessage', {
    chat_id: chatId,
    text: `Дякуємо! Ваш бал AI-видимості для «${report.brand}»: *${report.score ?? '—'}/100*\n\nПовний PDF-звіт з деталями — нижче 👇`,
    parse_mode: 'Markdown',
    reply_markup: { remove_keyboard: true }
  });

  try {
    const pdfBuffer = await buildReportPdf({
      brand: report.brand,
      niche: report.niche,
      score: report.score,
      engines: report.engines || [],
      zoneOfInvisibility: report.zoneOfInvisibility || [],
      issues: report.issues || [],
      website: report.website, recommendations: report.recommendations, recognitionScore: report.recognitionScore, recommendationScore:report.recommendationScore, queryPlan:report.queryPlan, ts:report.ts, reportUrl:`${process.env.RENDER_EXTERNAL_URL || `https://${req.get('host')}`}/report/${token}`
    });
    await telegramSendDocument(chatId, pdfBuffer, `AI-Visibility-${report.brand}.pdf`, 'Ваш повний AI-звіт');
  } catch (pdfErr) {
    console.error('Помилка генерації PDF для Telegram:', pdfErr);
  }

  // Keep the report available for subsequent delivery attempts.
  awaitingPhone.delete(chatId);

  // Реєструємо в чергу прогріву + загальну базу підписників. source
  // позначає воронку, з якої прийшла людина — зараз лише "ai-scanner",
  // але майбутні лід-магніти реєструватимуть людей сюди ж під своїм
  // source, у ту саму базу.
  const leads = loadTelegramLeads();
  const existing = leads.find(l => l.chatId === chatId);
  if (existing) {
    existing.phone = phone;
  } else {
    leads.push({
      chatId, phone, source: 'ai-scanner', tags: ['ai-scanner'],
      brand: report.brand, niche: report.niche, score: report.score,
      website:report.website, recommendations:report.recommendations,
      startedAt: new Date().toISOString(),
      sentIntro: false, sentDay1: false, sentDay3: false, sentDay5: false
    });
  }
  saveTelegramLeads(leads);

  if (LEAD_WEBHOOK_URL) {
    fetch(LEAD_WEBHOOK_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '', phone: phone || '', email: '', brand: report.brand, niche: report.niche || '',
        score: report.score ?? null, status: 'Telegram-бот', ts: new Date().toISOString()
      })
    }).catch(e => console.warn('Помилка відправки Telegram-ліда на LEAD_WEBHOOK_URL:', e));
  }
}

app.post('/telegram-webhook', async (req, res) => {
  res.sendStatus(200); // Telegram чекає швидку відповідь, обробляємо асинхронно нижче
  try {
    const msg = req.body?.message;
    if (!msg) return;
    const chatId = msg.chat.id;
    const text = (msg.text || '').trim();

    if (text.startsWith('/start')) {
      const token = text.split(' ')[1];
      const report = token ? await reportStore.get(token) : null;

      if (!report) {
        await telegramSend('sendMessage', {
          chat_id: chatId,
          text: 'Привіт! Схоже, посилання застаріло або відкрите не з сайту. Зробіть новий скан на services.topmarketing.com.ua і натисніть кнопку "Отримати в Telegram" ще раз.'
        });
        return;
      }

      // Не надсилаємо звіт одразу — спершу просимо номер телефону через
      // нативну кнопку Telegram (людина тисне, номер підтягується сам,
      // нічого вручну вводити не треба).
      awaitingPhone.set(chatId, token);
      await telegramSend('sendMessage', {
        chat_id: chatId,
        text: `Бачу ваш результат для «${report.brand}»! Щоб надіслати повний аналіз і PDF-звіт, поділіться, будь ласка, номером телефону — кнопкою нижче.`,
        reply_markup: {
          keyboard: [[{ text: '📱 Поділитися номером', request_contact: true }]],
          resize_keyboard: true,
          one_time_keyboard: true
        }
      });
      return;
    }

    // Людина поділилась контактом через кнопку — Telegram сам присилає
    // перевірений номер, підробити його важче, ніж вписати в звичайну форму.
    if (msg.contact && msg.contact.phone_number) {
      const token = awaitingPhone.get(chatId);
      if (!token) {
        await telegramSend('sendMessage', { chat_id: chatId, text: 'Дякуємо! Але я не бачу активного запиту на звіт — почніть із посилання на сайті.' });
        return;
      }
      await deliverTelegramReport(chatId, token, msg.contact.phone_number);
      return;
    }

    // Запасний варіант — людина просто написала номер текстом, а не
    // натиснула кнопку. Приймаємо і це, аби не створювати зайвого тертя.
    if (awaitingPhone.has(chatId) && isPhoneLikeText(text)) {
      const token = awaitingPhone.get(chatId);
      await deliverTelegramReport(chatId, token, text);
      return;
    }
  } catch (err) {
    console.error('Помилка обробки telegram-webhook:', err);
  }
});

// ---- Крок 3: чергу прогріву перевіряє зовнішній пінгер ----
app.get('/api/telegram-cron', async (req, res) => {
  const leads = loadTelegramLeads();
  const now = Date.now();
  let sentCount = 0;

  for (const lead of leads) {
    const hoursSince = (now - new Date(lead.startedAt).getTime()) / (1000 * 60 * 60);

    if (hoursSince >= 1 && !lead.sentIntro) {
      try {
        const introBuffer = fs.readFileSync(TELEGRAM_INTRO_IMAGE_PATH);
        await telegramSendPhoto(lead.chatId, introBuffer, 'intro-post.jpg', TELEGRAM_INTRO_MESSAGE);
      } catch (e) {
        console.warn('Не вдалось надіслати вступний пост:', e);
      }
      lead.sentIntro = true; sentCount++;
    } else if (hoursSince >= 24 && !lead.sentDay1) {
      await telegramSend('sendMessage', { chat_id: lead.chatId, text: TELEGRAM_DAY1_MESSAGE });
      lead.sentDay1 = true; sentCount++;
    } else if (hoursSince >= 72 && !lead.sentDay3) {
      await telegramSend('sendMessage', { chat_id: lead.chatId, text: TELEGRAM_DAY3_MESSAGE });
      lead.sentDay3 = true; sentCount++;
    } else if (hoursSince >= 120 && !lead.sentDay5) {
      await telegramSend('sendMessage', { chat_id: lead.chatId, text: TELEGRAM_DAY5_MESSAGE });
      lead.sentDay5 = true; sentCount++;
    }
  }

  saveTelegramLeads(leads);
  res.json({ ok: true, checked: leads.length, sent: sentCount });
});

// ---- Ручна розсилка — окремо від автоматичного прогріву 1/3/5 днів ----
// Приклад виклику (POST, JSON body):
// { "secret": "...", "message": "текст", "source": "ai-scanner" }
// Поле "source" необов'язкове — якщо не вказати, піде всій базі підписників
// незалежно від того, з якої воронки/лід-магніту вони прийшли.
// multer розбирає multipart/form-data — інші поля (secret, message, source,
// mediaUrl) опиняються у req.body так само, як при JSON, файл — у req.file.
app.post('/api/telegram-broadcast', uploadMedia.single('file'), async (req, res) => {
  if (!TELEGRAM_ADMIN_SECRET) {
    return res.status(400).json({ error: 'TELEGRAM_ADMIN_SECRET не налаштовано на сервері — розсилка вимкнена' });
  }
  const { secret, message, source, mediaUrl } = req.body || {};
  if (secret !== TELEGRAM_ADMIN_SECRET) {
    return res.status(401).json({ error: 'Невірний пароль' });
  }
  if (!message || typeof message !== 'string' || !message.trim()) {
    return res.status(400).json({ error: 'Поле "message" обовʼязкове' });
  }

  // Визначаємо тип медіа з файлу (MIME) чи розширення URL — окремого
  // селектора "фото/відео" в формі не треба, вгадуємо самі.
  const VIDEO_EXT = /\.(mp4|mov|webm|mkv|avi)(\?|$)/i;
  let mediaKind = null; // 'photo' | 'video' | null
  let mediaSource = null; // Buffer або URL-рядок
  let mediaFilename = null;

  if (req.file) {
    mediaKind = req.file.mimetype.startsWith('video/') ? 'video' : 'photo';
    mediaSource = req.file.buffer;
    mediaFilename = req.file.originalname;
  } else if (mediaUrl && mediaUrl.trim()) {
    mediaKind = VIDEO_EXT.test(mediaUrl.trim()) ? 'video' : 'photo';
    mediaSource = mediaUrl.trim();
  }

  const leads = loadTelegramLeads();
  const targets = source ? leads.filter(l => l.source === source || (l.tags || []).includes(source)) : leads;

  let sent = 0;
  const failed = [];
  for (const lead of targets) {
    let result;
    if (mediaKind === 'photo') {
      result = await telegramSendPhoto(lead.chatId, mediaSource, mediaFilename, message);
    } else if (mediaKind === 'video') {
      result = await telegramSendVideo(lead.chatId, mediaSource, mediaFilename, message);
    } else {
      result = await telegramSend('sendMessage', { chat_id: lead.chatId, text: message });
    }
    if (result.ok) sent++;
    else failed.push({ chatId: lead.chatId, error: result.description || result.error });
    // Невелика пауза, щоб не впертись у ліміт Telegram (~30 повідомлень/сек)
    await new Promise(r => setTimeout(r, 50));
  }

  res.json({ ok: true, targeted: targets.length, sent, failed, mediaKind });
});

// ==================== SENDPULSE-ІНТЕГРАЦІЯ (для одного бота) ====================
// Коли Telegram-бот повністю під керуванням SendPulse (їхній вебхук, їхній
// конструктор), унікальну частину — реальний скан і персональний PDF —
// SendPulse викликає САМЕ ТУТ через свій блок "API Request" у потоці.
//
// Приклад запиту з боку SendPulse (POST, JSON):
// { "token": "{{start-параметр з deep-link}}", "phone": "{{номер з Request Contact}}", "chatId": "{{chat id}}" }
//
// Відповідь:
// { "ok": true, "score": 62, "brand": "...", "tier": "На радарах", "pdfUrl": "https://.../reports/xxx.pdf" }
// Підставте ці поля як змінні у наступні кроки потоку (текст балу + "Send file by URL").
function pdfRecipient(req,res) {
  const secret=process.env.SENDPULSE_TRACKING_SECRET;
  if(!trustedSendPulse(req.get('x-sendpulse-tracking-secret'),secret)) {
    res.status(401).json({ok:false}); return null;
  }
  const {token,chatId}=req.body||{};
  if(!validReportToken(token)||!/^\d{4,20}$/.test(String(chatId||''))) {
    res.status(422).json({ok:false}); return null;
  }
  if(!reportStore.durable) { res.status(503).json({ok:false}); return null; }
  return createHmac('sha256',secret).update('telegram-pdf:'+chatId).digest('hex');
}
// The native SendPulse panel and the Telegram in-app page share one state.
const geoV4TestContact=chatId=>(process.env.GEO_V4_TEST_CHAT_IDS||'').split(',').map(v=>v.trim()).includes(String(chatId));
const geoTestContact=chatId=>geoV4TestContact(chatId)||(process.env.GEO_TEST_TELEGRAM_IDS||'').split(',').map(v=>v.trim()).includes(String(chatId));
const geoEnabled=()=>process.env.GEO_FUNNEL_ENABLED==='true'&&Boolean(geoStore);
const geoBase=req=>process.env.RENDER_EXTERNAL_URL||`https://${req.get('host')}`;
const geoCrmWorker=geoStore?createGeoCrmWorker({store:geoStore}):null;
const geoNotifier=geoStore?createGeoNotifier({store:geoStore,send:telegramSend,base:process.env.RENDER_EXTERNAL_URL}):null;
const geoDispatchWorker=geoDispatch?createGeoDispatchWorker({dispatch:geoDispatch}):null;
async function ensureGeoAuditPdf(token){
 const cached=await geoStore.auditPdf(token);if(cached)return cached;
 const job=await geoStore.job(token);if(job?.status!=='ready'||!job.data.report)throw Error('Audit is not ready');
 const base=process.env.RENDER_EXTERNAL_URL;
 const bytes=await buildReportPdf({...job.data.report,isServiceAudit:true,reportUrl:`${base}/geo/${token}/audit`});
 return geoStore.saveAuditPdf(token,bytes);
}
const geoPanelRelay=geoDispatch?createGeoPanelRelay({dispatch:geoDispatch,store:geoStore,reportStore,send:telegramSend,base:process.env.RENDER_EXTERNAL_URL}):null;
const geoAuditSender=geoDispatch?createGeoAuditSender({dispatch:geoDispatch,store:geoStore,send:telegramSend,ensurePdf:ensureGeoAuditPdf,base:process.env.RENDER_EXTERNAL_URL}):null;
const geoWorker=geoStore?createGeoWorker({store:geoStore,reportStore,
 plan:async prompt=>{const r=await askClaude(prompt,{maxTokens:1300,model:ANALYSIS_MODEL,timeoutMs:PLAN_TIMEOUT_MS});if(r.error||r.truncated)throw Error('Query planner unavailable');return r.text;},
 scan:runDiscoveryQuery,otterly:createOtterlyContext()}):null;
async function geoResult(req,token,session,report,channel='web'){return geoView(session,report,await geoStore.job(token),geoBase(req),token,channel);}
const syncContactMenu=createContactMenu(telegramSend);
// Owner-only operational status/repair. No raw phone, payload or webhook URL is returned.
app.post('/api/lead-delivery/status',async(req,res)=>{
 res.set('Cache-Control','no-store');
 if(!trustedSendPulse(req.get('x-sendpulse-tracking-secret'),process.env.SENDPULSE_TRACKING_SECRET)||!geoV4TestContact(req.body?.operatorChatId))return res.status(401).json({ok:false});
 const {token,action='status'}=req.body||{};
 if(!validReportToken(token)||!['status','repair','receipt'].includes(action))return res.status(422).json({ok:false});
 if(!reportStore.durable)return res.status(503).json({ok:false});
 try{
  if(action==='receipt'){const accepted=await leadDeliveryOutbox.acceptReceipt(token,req.body.ack);return res.status(accepted?200:409).json({ok:accepted});}
  const report=await reportStore.get(token);if(!report)return res.status(404).json({ok:false});
  const state=(await reportStore.db.query('SELECT state FROM geo_funnel_sessions WHERE token=$1',[token])).rows[0]?.state;
  if(!state?.phone)return res.status(422).json({ok:false,reason:'no_verified_contact'});
  const identity=makeContactEvent(state.phone,report.attribution);
  if(!identity)return res.status(422).json({ok:false,reason:'invalid_contact_or_denied'});
  let repairedMeta=false;
  if(action==='repair'){
   if(state.isTest===true)return res.status(422).json({ok:false,reason:'test_contact'});
   await dispatchCrmLead({phone:state.phone,brand:report.brand,niche:report.niche,website:report.website,score:report.score,reportToken:token,attribution:report.attribution});
   const original=await leadDeliveryOutbox.status(token);
   if(original&&Date.now()-new Date(original.created_at).getTime()<6*86400000){
    const queued=await conversionOutbox.enqueueMeta({...identity,submissionId:token,time:new Date(original.created_at).toISOString()});repairedMeta=queued.inserted;
   }
   const metaId=await conversionOutbox.metaId(identity,token);
   const meta=(await reportStore.db.query("SELECT payload FROM ad_conversion_outbox WHERE event_id=$1 AND platform='meta'",[metaId])).rows[0];
   if(meta){
    const attribution=cleanAttribution(report.attribution,report.ts);
    // Keep the original contact timestamp, event ID and existing hashed identifiers.
    repairedMeta=(await conversionOutbox.repairUnmatchedMeta({...meta.payload,attribution}))||repairedMeta;
   }
  }
  const metaId=await conversionOutbox.metaId(identity,token);
  const conversions=(await reportStore.db.query("SELECT platform,status,attempts,receipt,error_code,created_at FROM ad_conversion_outbox WHERE (platform='meta' AND event_id=$2) OR (platform<>'meta' AND event_id=$1) ORDER BY platform",[identity.id,metaId])).rows;
  const pdf=(await reportStore.db.query('SELECT delivered_at FROM ai_visibility_pdf_deliveries WHERE report_token=$1',[token])).rows[0];
  res.json({ok:true,brand:report.brand,pdfDeliveredAt:pdf?.delivered_at||null,leadDelivery:await leadDeliveryOutbox.status(token),conversions,repairedMeta});
 }catch{res.status(503).json({ok:false,reason:'status_unavailable'});}
});
app.post('/api/bot-menu-access',async(req,res)=>{
 res.set('Cache-Control','no-store');
 if(!trustedSendPulse(req.get('x-sendpulse-tracking-secret'),process.env.SENDPULSE_TRACKING_SECRET))return res.status(401).json({ok:false});
 const chatId=String(req.body?.chatId||'');
 if(!/^\d{4,20}$/.test(chatId))return res.status(422).json({ok:false});
 try{
  if(req.body.diagnostics===true&&geoV4TestContact(chatId)){
   const global=await telegramSend('getMyCommands',{}),personal=await telegramSend('getMyCommands',{scope:{type:'chat',chat_id:chatId}});
   return res.json({ok:global.ok===true&&personal.ok===true,global:global.result||[],personal:personal.result||[]});
  }
  if(typeof req.body.hasContact!=='boolean')return res.status(422).json({ok:false});
  return res.json(await syncContactMenu(chatId,req.body.hasContact));
 }catch{return res.status(503).json({ok:false});}
});
app.post('/api/bot-discussions/:action',async(req,res)=>{
 res.set('Cache-Control','no-store');
 if(!trustedSendPulse(req.get('x-sendpulse-tracking-secret'),process.env.SENDPULSE_TRACKING_SECRET))return res.status(401).json({ok:false});
 if(!botDiscussions)return res.status(503).json({ok:false});
 try{
  if(req.params.action==='events'){
   const result=await botDiscussions.accept(req.body?.events);
   res.json(result);void deliverCrmLeads().catch(()=>console.warn('Consultation delivery deferred'));return;
  }
  if(req.params.action==='receipt')return res.json(await botDiscussions.receipt(req.body||{}));
  return res.status(404).json({ok:false});
 }catch{return res.status(503).json({ok:false});}
});
app.post('/api/bot-menu',async(req,res)=>{
 res.set('Cache-Control','no-store');
 if(!trustedSendPulse(req.get('x-sendpulse-tracking-secret'),process.env.SENDPULSE_TRACKING_SECRET))return res.status(401).json({ok:false});
 const chatId=String(req.body?.chatId||'');
 if(!/^\d{4,20}$/.test(chatId))return res.status(422).json({ok:false});
 const contactProvided=hasSharedContact(req.body?.phone);
 if(!contactProvided)return res.json(await botMenu({contactProvided:false,base:process.env.RENDER_EXTERNAL_URL||geoBase(req)}));
 void syncContactMenu(chatId,true).catch(()=>console.warn('Contact menu sync deferred'));
 if(!reportStore.durable||!geoStore)return res.status(503).json({ok:false});
 const subject=createHmac('sha256',process.env.SENDPULSE_TRACKING_SECRET).update('telegram-pdf:'+chatId).digest('hex');
 try{return res.json(await botMenu({db:reportStore.db,geoStore,discussions:botDiscussions,subject,chatId,phone:req.body?.phone,isTest:geoTestContact(chatId),contactProvided,action:req.body?.action||'open',base:process.env.RENDER_EXTERNAL_URL||geoBase(req)}));}
 catch(error){return res.status([409,422].includes(error.status)?error.status:503).json({ok:false});}
});
app.use('/geo-assets',express.static(path.join(path.dirname(fileURLToPath(import.meta.url)),'assets','geo'),{maxAge:'1d',immutable:false}));
// Make receives an opaque one-use capability; neither a chat id nor arbitrary
// content from the public webhook is trusted as an instruction to send.
app.post('/api/geo-dispatch/:action',async(req,res)=>{
 res.set('Cache-Control','no-store');
 if(!geoEnabled()||!geoDispatch)return res.status(503).json({ok:false});
 try{
  const {dispatch_id,capability}=req.body||{};
  if(req.params.action==='prepare')return res.json(await geoDispatch.prepare(dispatch_id,capability));
  if(req.params.action==='claim')return res.json(await geoDispatch.claim(dispatch_id,capability,req.body));
  if(req.params.action==='receipt')return res.json(await geoDispatch.receipt(dispatch_id,capability,req.body.accepted===true));
  if(req.params.action==='render-panel')return res.json(await geoPanelRelay({...req.body,messages:req.body.history?.data||req.body.messages}));
  if(req.params.action==='send-audit')return res.json(await geoAuditSender(req.body));
  if(req.params.action==='audit-receipt')return res.json(await geoDispatch.pdfReceipt(req.body.dispatch_id,req.body.capability,{success:req.body.success===true,messageId:Number(req.body.messageId)}));
  return res.status(404).json({ok:false});
 }catch{return res.status(503).json({ok:false});}
});
app.post('/api/geo-funnel',async(req,res)=>{
 if(!geoEnabled())return res.status(503).json({ok:false,reason:'geo_not_enabled'});
 const subject=pdfRecipient(req,res);if(!subject)return;
 try{
  const {token,choice='open',answer,revision}=req.body;
  if(choice==='open'&&req.body.completeReceipt===true)await reportStore.completePdfDelivery(token,subject);
  if(!await reportStore.wasPdfDelivered(token,subject))return res.status(404).json({ok:false});
  const report=await reportStore.get(token);if(!report)return res.status(404).json({ok:false});
  if(req.body.ownerDiagnostics===true&&geoV4TestContact(req.body.chatId)){
   const bot=await telegramSend('getMe',{});
   return res.json({ok:bot.ok===true,telegramIdentity:bot.ok?{id:bot.result.id,username:bot.result.username}:null});
  }
  // An explicitly allow-listed owner can reset only their delivered conversation
  // for rollout QA. Reports, paid jobs and CRM records are never removed.
  if(req.body.ownerTestReset===true&&geoV4TestContact(req.body.chatId)){
   const old=await geoStore.open(token,subject,report);
   if(old)await geoStore.save(token,subject,old.revision,{...old.state,...initialGeoV4(old.state.services||[]),isTest:true,telegramChatId:String(req.body.chatId)});
  }
  const session=await advanceGeo({store:geoStore,token,subject,report,choice,answer,revision,channel:'bot'});
  await geoStore.bindTelegram(token,subject,req.body.chatId);
  if(req.body.phone)await geoStore.setContact(token,subject,req.body.phone,geoTestContact(req.body.chatId));
  const view=await geoResult(req,token,session,report,'bot');
  res.json({...view,pdfUrl:`${geoBase(req)}/reports/${token}.pdf`,reportUrl:`${geoBase(req)}/report/${token}`});
  if(choice!=='status')await geoDispatch.queuePanel(token,subject,session);
  if(process.env.GEO_PANEL_SYNC_ENABLED==='true'){const wake=setTimeout(()=>{void geoDispatchWorker().catch(()=>{});},1500);wake.unref();}
  void geoCrmWorker().catch(()=>{});
  void geoWorker().catch(()=>console.warn('GEO worker unavailable'));
 }catch(error){console.warn('GEO transition failed:',error.message);res.status(503).json({ok:false});}
});
const geoHeaders={'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow, noarchive','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'};
// A private report URL is already a bearer capability. Only the authenticated
// SendPulse flow can create its session; arbitrary report tokens cannot scan.
async function pageSession(req,res){
 res.set(geoHeaders);
 if(!geoEnabled()||!validReportToken(req.params.token)) {res.sendStatus(404);return null;}
 const {rows}=await reportStore.db.query('SELECT state,revision FROM geo_funnel_sessions WHERE token=$1',[req.params.token]);
 const report=await reportStore.get(req.params.token);
 if(!rows[0]||!report){res.status(404).type('text').send('Почніть із персонального посилання у Telegram-боті.');return null;}
 return {session:rows[0],report,job:await geoStore.job(req.params.token)};
}
app.get('/geo/:token/audit.pdf',async(req,res)=>{
 try{const data=await pageSession(req,res);if(!data)return;if(data.job?.status!=='ready')return res.sendStatus(404);
  const pdf=await ensureGeoAuditPdf(req.params.token);
  res.set('Content-Disposition',`attachment; filename="Top-Marketing-Service-Audit.pdf"; filename*=UTF-8''${encodeURIComponent('Top-Marketing-'+String(data.job.data.service||'Service').slice(0,80)+'.pdf')}`);
  res.type('pdf').send(pdf);
 }catch{res.status(503).type('text').send('PDF тимчасово недоступний. Повторіть відкриття документа.');}
});
app.get('/geo/:token/material/:key',async(req,res)=>{
 try{const data=await pageSession(req,res);if(!data)return;
  const resources=geoOfferResources;
  if(!Object.hasOwn(resources,req.params.key))return res.sendStatus(404);
  const {rows}=await reportStore.db.query('SELECT subject FROM geo_funnel_sessions WHERE token=$1',[req.params.token]);
  const active=await reportStore.db.query(`SELECT token FROM geo_funnel_sessions WHERE subject=$1 AND state->>'stage'='audit' AND COALESCE(state->>'pdfDelivered','false')<>'true' ORDER BY updated_at DESC LIMIT 1`,[rows[0].subject]);
  if(active.rows[0])return res.redirect(303,`/geo/${active.rows[0].token}`);
  const patch={...(req.params.key==='forecast'?{paused:true,openedForecastAt:Date.now()}:{openedChatgptAt:Date.now(),stepAt:Date.now()}),seen:[...new Set([...(data.session.state.seen||[]),req.params.key==='forecast'?'forecast':'chatgpt'])]};
  await reportStore.db.query(`UPDATE geo_funnel_sessions SET state=state || $3::jsonb WHERE token=$1 AND revision=$2 AND state->>'stage'<>'audit'`,[req.params.token,data.session.revision,JSON.stringify(patch)]);
  res.redirect(302,resources[req.params.key]);
 }catch{res.status(503).type('text').send('Матеріал тимчасово недоступний. Спробуйте ще раз.');}
});
app.get(['/geo/:token','/geo/:token/audit','/geo/:token/plan'],async(req,res)=>{
 try{const data=await pageSession(req,res);if(!data)return;
  res.set('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  const view=await geoResult(req,req.params.token,data.session,data.report);
  res.type('html').send(renderGeoPage({token:req.params.token,...data,view,tab:req.path.endsWith('/audit')?'audit':req.path.endsWith('/plan')?'plan':'home'}));
 }catch{res.status(503).type('text').send('Результат тимчасово недоступний. Спробуйте ще раз.');}
});
app.post('/geo/:token/action',async(req,res)=>{
 // Prevent cross-site browser submissions; bot requests use the secret route.
 const origin=req.get('origin');if(origin&&origin!==new URL(geoBase(req)).origin)return res.sendStatus(403);
 if(!req.is('application/json'))return res.sendStatus(415);
 try{const data=await pageSession(req,res);if(!data)return;
  const {rows}=await reportStore.db.query('SELECT subject FROM geo_funnel_sessions WHERE token=$1',[req.params.token]);
  const session=await advanceGeo({store:geoStore,token:req.params.token,subject:rows[0].subject,report:data.report,choice:req.body.choice,answer:req.body.answer,revision:req.body.revision});
  res.json(await geoResult(req,req.params.token,session,data.report));void geoCrmWorker().catch(()=>{});
  void geoWorker().catch(()=>{});
 }catch{res.status(503).json({ok:false});}
});
app.post('/api/sendpulse-report/receipt',async(req,res)=>{
  const subject=pdfRecipient(req,res);
  if(!subject)return;
  try {
    const {token,operation}=req.body;
    if(!['complete','reopen'].includes(operation))return res.status(422).json({ok:false});
    const found=operation==='complete'?await reportStore.completePdfDelivery(token,subject):await reportStore.wasPdfDelivered(token,subject);
    if(!found)return res.status(404).json({ok:false});
    const base=process.env.RENDER_EXTERNAL_URL||`https://${req.get('host')}`;
    return res.json({ok:true,pdfUrl:`${base}/reports/${token}.pdf`,reportUrl:`${base}/report/${token}`});
  } catch {return res.status(503).json({ok:false});}
});
app.post('/api/sendpulse-report', async (req, res) => {
  try {
    const { token, phone, chatId } = req.body || {};
    if (!validReportToken(token)) return res.status(400).json({ ok: false, error: 'Коректний код звіту обов’язковий' });
    const guarded=req.body.deliveryMode==='once';
    const subject=guarded?pdfRecipient(req,res):null;
    if(guarded&&!subject)return;

    if(guarded&&hasSharedContact(phone)){
      void syncContactMenu(chatId,true).catch(()=>console.warn('Contact menu sync deferred'));
      await botDiscussions?.pauseForecast(chatId);
    }

    const report = await reportStore.get(token);
    if (!report) {
      return res.status(404).json({ ok: false, error: 'Звіт застарів або не знайдений — зробіть новий скан на сайті' });
    }

    // Record authenticated contact independently from PDF generation/delivery.
    let conversionStatus = 'no_contact';
    const geoTest=guarded&&geoTestContact(chatId);
    if(geoTest)conversionStatus='test_ignored';
    if (phone&&!geoTest) {
      const event = makeContactEvent(phone, report.attribution);if(event)event.submissionId=token;
      conversionStatus = !event ? 'invalid_contact_or_denied' : !conversionOutbox ? 'storage_not_configured' :
        !trustedSendPulse(req.get('x-sendpulse-tracking-secret'), process.env.SENDPULSE_TRACKING_SECRET) ? 'unverified_source' : 'queued';
      if (conversionStatus === 'queued') {
        try { await conversionOutbox.enqueue(event); }
        catch { conversionStatus = 'queue_unavailable'; console.warn('Conversion queue unavailable'); }
      }
    }

    // Persist the lead before the once-only PDF guard. A delivery retry cannot lose it.
    if(phone&&!geoTest&&!isGoogleValidation(report.attribution)&&trustedSendPulse(req.get('x-sendpulse-tracking-secret'),process.env.SENDPULSE_TRACKING_SECRET))
      await dispatchCrmLead({phone,brand:report.brand,niche:report.niche,website:report.website,score:report.score,reportToken:token,attribution:report.attribution});

    let pdfBuffer = await reportStore.getPdf(token);
    if (!pdfBuffer) pdfBuffer = await buildReportPdf({
      brand: report.brand,
      niche: report.niche,
      score: report.score,
      engines: report.engines || [],
      zoneOfInvisibility: report.zoneOfInvisibility || [],
      issues: report.issues || [],
      website: report.website, recommendations: report.recommendations, recognitionScore: report.recognitionScore, recommendationScore:report.recommendationScore, queryPlan:report.queryPlan, ts:report.ts, reportUrl:`${process.env.RENDER_EXTERNAL_URL || `https://${req.get('host')}`}/report/${token}`
    });

    const filename = `${token}.pdf`;
    await reportStore.savePdf(token, pdfBuffer);
    const baseUrl = process.env.RENDER_EXTERNAL_URL || `https://${req.get('host')}`;
    const pdfUrl = `${baseUrl}/reports/${filename}`;

    let tier;
    const score = report.score;
    if (score === null || score === undefined) tier = 'Недостатньо даних';
    else if (score < 30) tier = 'Поза радаром';
    else if (score < 60) tier = 'На радарах';
    else if (score < 85) tier = 'Впізнають';
    else tier = 'Лідер сигналу';

    // Generated PDFs and reports remain available for later requests.
    if(guarded&&!await reportStore.beginPdfDelivery(token,subject))
      return res.status(409).json({ok:false,reason:'delivery_in_progress_or_complete'});

    if (LEAD_WEBHOOK_URL && phone && !geoTest && !isGoogleValidation(report.attribution) && await reportStore.claimLeadNotification(token)) {
      fetch(LEAD_WEBHOOK_URL, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: '', phone: phone || '', email: '', brand: report.brand, niche: report.niche || '',
          website:report.website || '', reportToken:token, attribution:report.attribution || {}, conversionStatus,
          score: report.score ?? null, status: 'Telegram-бот (SendPulse)', ts: new Date().toISOString()
        })
      }).then(response => { if (!response.ok) throw new Error('Lead webhook failed'); }).catch(async e => {
        await reportStore.releaseLeadNotification(token).catch(() => {});
        console.warn('SendPulse lead webhook failed:', e.message);
      });
    }

    if(geoEnabled()&&guarded&&subject){await geoStore.open(token,subject,report);await geoStore.setContact(token,subject,phone,geoTest);}
    const insight=buildReportInsights(report);
    const reportUrl=`${baseUrl}/report/${token}`;
    const metrics=basicMetrics(report);
    const reportSummary=`Ваш звіт для «${String(report.brand).slice(0,100)}» готовий.\n\nЗнання бренду: ${insight.recognitionScore ?? '—'}/100\nРекомендації: ${metrics.recommendationPercent ?? '—'}% (${metrics.recommendedAnswers}/${metrics.checkedAnswers})\nСценарії з рекомендацією: ${metrics.recommendedScenarios}/${metrics.totalScenarios}\nПовнота відповідей: ${metrics.coveragePercent}%\nОцінено ${insight.checkedAnswers}/${insight.expectedAnswers} відповідей.\n\n${insight.topFinding}\n\nУ PDF - усі запити, конкуренти й пріоритетні дії.`;
    const reportGuide=insight.actions.map((action,i)=>`${i+1}. ${action.title}\n${action.action}`).join('\n\n');
    res.json({ ok: true, basicMetrics:metrics, geoPageUrl:geoEnabled()?`${baseUrl}/geo/${token}`:null, score: report.score, brand: report.brand, tier, pdfUrl, reportUrl, reportSummary, reportGuide, queryCount:insight.checkedQueries, expectedQueryCount:insight.expectedQueries, checkedAnswers:insight.checkedAnswers, expectedAnswers:insight.expectedAnswers, topFinding:insight.topFinding, topCompetitor:insight.topCompetitor, priorityAction:insight.priorityAction, insightConfidence:insight.confidence, conversionStatus, recognitionScore:report.recognitionScore ?? report.score, recognitionStatus:assessmentStatus(report.recognitionScore ?? report.score).label,recommendationStatus:assessmentStatus(report.recommendationScore ?? report.recommendations?.score,'recommendation').label,recommendationScore:report.recommendationScore ?? report.recommendations?.score ?? null, recommendations:report.recommendations || null });
  } catch (err) {
    console.error('Помилка /api/sendpulse-report:', err);
    res.status(500).json({ ok: false, error: 'Внутрішня помилка сервера' });
  }
});

// ---- Одноразово: зареєструвати вебхук у Telegram (відкрити раз у браузері) ----
app.get('/api/telegram-setup', async (req, res) => {
  if (!TELEGRAM_BOT_TOKEN) return res.json({ ok: false, error: 'TELEGRAM_BOT_TOKEN не налаштовано на сервері' });
  const baseUrl = process.env.RENDER_EXTERNAL_URL || `https://${req.get('host')}`;
  const webhookUrl = `${baseUrl}/telegram-webhook`;
  const result = await telegramSend('setWebhook', { url: webhookUrl });
  res.json({ webhookUrl, result });
});

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    analysisVersion: 3,
    queryPlannerVersion: 5,
    recommendationPromptVersion: 4, knowledgeVersion: 7,
    performanceVersion:3,
    reportLayoutVersion:10,discoveryQueryCount:DISCOVERY_QUERY_COUNT,
    models:{chatgpt:OPENAI_MODEL,gemini:GEMINI_MODEL,perplexity:"sonar",claude:CLAUDE_MODEL,analysis:ANALYSIS_MODEL},
    deadlinesMs:{provider:PROVIDER_TIMEOUT_MS,analysis:ANALYSIS_TIMEOUT_MS,queryPlan:PLAN_TIMEOUT_MS},
    geoFunnel:{version:Number(process.env.GEO_FUNNEL_VERSION)||1,enabled:geoEnabled(),durable:Boolean(geoStore),makeDispatch:Boolean(process.env.GEO_DISPATCH_WEBHOOK),panelSync:process.env.GEO_PANEL_SYNC_ENABLED==='true',auditPdf:process.env.GEO_AUDIT_PDF_ENABLED==='true',otterlyConfigured:Boolean(process.env.OTTERLY_API_KEY&&process.env.OTTERLY_WORKSPACE_ID)},
    reportStorage: { kind: reportStore.kind, durable: reportStore.durable },
    adConversions: trackingStatus(process.env, reportStore.durable),
    leadDelivery:{durable:Boolean(leadDeliveryOutbox),makeConfigured:Boolean(CRM_LEAD_WEBHOOK_URL),requiresCrmAndSalesReceipt:true},
    keys: {
      openai: Boolean(OPENAI_API_KEY),
      gemini: Boolean(GEMINI_API_KEY),
      perplexity: Boolean(PERPLEXITY_API_KEY),
      anthropic: Boolean(ANTHROPIC_API_KEY),
      resend: Boolean(RESEND_API_KEY),
      leadWebhook: Boolean(LEAD_WEBHOOK_URL),
      telegramBot: Boolean(TELEGRAM_BOT_TOKEN)
    },
    leadWebhookUrlPreview: LEAD_WEBHOOK_URL ? LEAD_WEBHOOK_URL.slice(0, 45) + '...' : null
  });
});

export { app, buildReportPdf };
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  if (conversionOutbox) {
    const timer = setInterval(() => deliverConversions().catch(() => console.warn('Conversion worker unavailable')), 15000);
    timer.unref();
    void deliverConversions().catch(() => console.warn('Conversion worker unavailable'));
  }
  if(leadDeliveryOutbox){const timer=setInterval(()=>void deliverCrmLeads().catch(()=>console.warn('AI lead delivery worker unavailable')),15000);timer.unref();void deliverCrmLeads().catch(()=>console.warn('AI lead delivery worker unavailable'));}
  if(geoWorker){const timer=setInterval(()=>{void geoWorker().catch(()=>{});void geoCrmWorker().catch(()=>{});},30000);timer.unref();}
  if(geoNotifier){const timer=setInterval(()=>{void geoNotifier().catch(()=>{});},5000);timer.unref();}
  if(geoDispatchWorker){const timer=setInterval(()=>{void geoDispatchWorker().catch(()=>console.warn('GEO Make dispatch unavailable'));},5000);timer.unref();}
  app.listen(PORT, () => console.log(`AI-Visibility backend running on http://localhost:${PORT}`));
}

