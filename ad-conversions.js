import { createHash, timingSafeEqual } from 'node:crypto';
import {initMetaSubmissions,resolveMetaSubmission,submissionKey,transaction} from './meta-submissions.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const ID = /^[a-zA-Z0-9._~-]{1,512}$/;
// Reserved fake click IDs can only validate. They must never become live imports.
export function isGoogleValidation(attribution) {
  return typeof attribution?.gclid === 'string' && attribution.gclid.startsWith('tm_google_validation_');
}
export function normalizePhone(value) {
  if (typeof value !== 'string' || !/^[+\d\s().-]+$/.test(value)) return null;
  const digits = value.replace(/\D/g, '');
  return /^[1-9]\d{7,14}$/.test(digits) ? '+' + digits : null;
}
export function cleanAttribution(input = {}, observedAt) {
  const out = {};
  for (const key of ['gclid','gbraid','wbraid','fbclid','fbc','fbp']) {
    if (typeof input?.[key] === 'string' && ID.test(input[key])) out[key] = input[key];
  }
  // Preserve opaque TikTok identifiers without shortening a valid click ID.
  for (const key of ['ttclid','ttp','oppref','obref']) {
    if (typeof input?.[key] === 'string' && input[key].length > 0 && input[key].length <= 4096 && !/[\x00-\x20\x7f]/.test(input[key])) out[key] = input[key];
  }
  for (const key of ['utm_source','utm_medium','utm_campaign','utm_content','utm_term']) {
    if (typeof input?.[key] === 'string') out[key] = input[key].replace(/[\x00-\x1f]/g, '').slice(0,256);
  }
  out.consent = {};
  for (const key of ['adUserData','adPersonalization']) {
    if (['granted','denied'].includes(input?.consent?.[key])) out.consent[key] = input.consent[key];
  }
  if (out.consent.adUserData === 'denied') return {consent: out.consent};
  const capturedAt=Number.isFinite(input?.capturedAt)?input.capturedAt:observedAt;
  if(Number.isFinite(capturedAt)&&capturedAt>=946684800000&&capturedAt<=Date.now()+300000)out.capturedAt=Math.floor(capturedAt);
  // Meta allows formatting a real URL fbclid using the first observed timestamp.
  // Never invent a click ID or use a retry's time as a historical click time.
  if(out.fbclid&&!out.fbc&&out.capturedAt)out.fbc='fb.1.'+out.capturedAt+'.'+out.fbclid;
  return out;
}
export function trustedSendPulse(provided, expected) {
  if (!expected || typeof provided !== 'string') return false;
  const a = Buffer.from(provided), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
export function makeContactEvent(phone, attribution, now = Date.now()) {
  const normalized = normalizePhone(phone);
  if (!normalized) return null;
  const a = cleanAttribution(attribution);
  if (a.consent.adUserData === 'denied') return null;
  return {
    id: isGoogleValidation(a) ? 'tg_google_test_' + hash(normalized + ':' + a.gclid) : 'tg_contact_' + hash(normalized),
    time: new Date(now).toISOString(),
    metaPhone: hash(normalized.slice(1)), googlePhone: hash(normalized),
    attribution: a
  };
}
export function metaPayload(event, env) {
  if (isGoogleValidation(event.attribution)) return null;
  const a = event.attribution;
  const user_data = {};
  if (a.fbc) user_data.fbc = a.fbc;
  if (a.fbp) user_data.fbp = a.fbp;
  if (a.consent.adUserData === 'granted') user_data.ph = [event.metaPhone];
  if (!Object.keys(user_data).length) return null;
  const forecast = event.product === 'kpi_calculator';
  const payload = {data: [{event_name:'Lead', event_time:Math.floor(Date.parse(event.time)/1000),
    event_id:event.id, action_source:'chat', user_data, custom_data:{lead_source:'telegram',
      content_name:forecast ? 'KPI Calculator report' : 'AI Visibility report',
      lead_magnet:forecast ? 'kpi_calculator' : 'ai_visibility'}}]};
  if (env.META_TEST_EVENT_CODE) payload.test_event_code = env.META_TEST_EVENT_CODE;
  return payload;
}
export function googlePayload(event, env) {
  const a = event.attribution;
  const validateOnly = isGoogleValidation(a);
  const adIdentifiers = {};
  for (const k of ['gclid','gbraid','wbraid']) if (a[k]) adIdentifiers[k] = a[k];
  // A bot-only phone is not sufficient to establish the original Google click.
  if (!Object.keys(adIdentifiers).length) return null;
  const destination = {reference:'telegram', operatingAccount:{accountType:'GOOGLE_ADS',accountId:env.GOOGLE_ADS_CUSTOMER_ID.replace(/-/g,'')}, productDestinationId:env.GOOGLE_ADS_CONVERSION_ACTION_ID};
  if (env.GOOGLE_ADS_LOGIN_CUSTOMER_ID) destination.loginAccount = {accountType:'GOOGLE_ADS',accountId:env.GOOGLE_ADS_LOGIN_CUSTOMER_ID.replace(/-/g,'')};
  const item = {destinationReferences:['telegram'],transactionId:event.id,eventTimestamp:event.time,eventSource:'MESSAGE',adIdentifiers};
  const consent = {};
  for (const k of ['adUserData','adPersonalization']) if (a.consent[k]) consent[k] = a.consent[k] === 'granted' ? 'CONSENT_GRANTED' : 'CONSENT_DENIED';
  if (Object.keys(consent).length) item.consent = consent;
  if (!validateOnly && a.consent.adUserData === 'granted') item.userData = {userIdentifiers:[{phoneNumber:event.googlePhone}]};
  return {destinations:[destination],events:[item],...(validateOnly ? {validateOnly:true} : {}),...(item.userData ? {encoding:'HEX'} : {})};
}

// Telegram contacts are CRM events, not website form submissions.
// Third-party leads have no TikTok native lead_id; match using E.164 SHA-256.
// See TikTok's October 2026 CRM Signal Postback guide (third-party forms).
export function tiktokPayload(event, env) {
  if (isGoogleValidation(event.attribution) || event.attribution?.consent?.adUserData === 'denied') return null;
  if (!/^[a-f0-9]{64}$/.test(event.googlePhone || '')) return null;
  return {event_source:'crm',event_source_id:env.TIKTOK_CRM_EVENT_SET_ID,data:[{
    event:'TelegramContactShared',event_time:Math.floor(Date.parse(event.time)/1000),event_id:event.id,
    lead:{lead_event_source:'SendPulse'},user:{phone:event.googlePhone}
  }]};
}

// The conversion is completed in Telegram, so do not label it as a web form.
export function openaiAdsPayload(event) {
  if (isGoogleValidation(event.attribution) || event.attribution?.consent?.adUserData === 'denied') return null;
  const a = event.attribution || {};
  const user = {};
  if (a.obref) user.obref = a.obref;
  if (a.consent?.adUserData === 'granted' && /^[a-f0-9]{64}$/.test(event.metaPhone || '')) user.phone_numbers_sha256 = [event.metaPhone];
  return {validate_only:false,events:[{
    id:event.id,type:'registration_completed',timestamp_ms:Date.parse(event.time),
    action_source:'other',data:{type:'customer_action'},
    ...(a.oppref ? {oppref:a.oppref} : {}),
    ...(Object.keys(user).length ? {user} : {})
  }]};
}

// No volatile fallback for conversion delivery. SQL outbox survives redeploys.
export class ConversionOutbox {
  constructor(db) { this.db = db; }
  async init() {
    await this.db.query(`CREATE TABLE IF NOT EXISTS ad_conversion_outbox (
      event_id TEXT NOT NULL, platform TEXT NOT NULL, payload JSONB NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt TIMESTAMPTZ NOT NULL DEFAULT NOW(), receipt TEXT, error_code TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY(event_id, platform)
    )`);
    await initMetaSubmissions(this.db);
  }
  async enqueue(event) {
    if(!isGoogleValidation(event.attribution)&&event.submissionId)await this.enqueueMeta(event);
    for (const platform of (isGoogleValidation(event.attribution) ? ['google'] : event.submissionId?['google','tiktok','openaiAds']:['meta','google','tiktok','openaiAds'])) await this.db.query(
      'INSERT INTO ad_conversion_outbox(event_id,platform,payload) VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING',
      [event.id,platform,JSON.stringify(event)]);
  }
  async enqueueMeta(event){
    return transaction(this.db,async c=>{
      const resolved=await resolveMetaSubmission(c,event);
      const inserted=await c.query(`INSERT INTO ad_conversion_outbox(event_id,platform,payload) VALUES($1,'meta',$2::jsonb)
        ON CONFLICT DO NOTHING RETURNING event_id`,[resolved.id,JSON.stringify(resolved)]);
      return {id:resolved.id,inserted:inserted.rows.length===1};
    });
  }
  async metaId(event,token){return (await this.db.query('SELECT event_id FROM meta_submission_bindings WHERE submission_key=$1',[submissionKey({...event,submissionId:token})])).rows[0]?.event_id||event.id;}
  async claim(platform) {
    const {rows} = await this.db.query(`UPDATE ad_conversion_outbox SET next_attempt=NOW()+INTERVAL '2 minutes', attempts=attempts+1
      WHERE (event_id,platform) IN (SELECT event_id,platform FROM ad_conversion_outbox
      WHERE platform=$1 AND status IN ('pending','processing') AND next_attempt<=NOW()
      ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`, [platform]);
    return rows[0];
  }
  async importForecastMeta(pixelId, testMode) {
    if (!this.forecastQueueSeen) {
      const available = await this.db.query("SELECT to_regclass('forecast_meta_contacts') IS NOT NULL AS present");
      if (!available.rows[0].present) return;
      this.forecastQueueSeen = true;
      console.info('Forecast Meta contact queue connected', {pixelId:/^\d+$/.test(pixelId) ? pixelId : null, mode:testMode ? 'test' : 'live'});
    }
    const scoped=(await this.db.query("SELECT event_id FROM forecast_meta_contacts WHERE payload ? 'submissionId' ORDER BY confirmed_at LIMIT 50")).rows;
    for(const f of scoped)await transaction(this.db,async c=>{
      const row=(await c.query('SELECT event_id,payload,confirmed_at FROM forecast_meta_contacts WHERE event_id=$1 FOR UPDATE SKIP LOCKED',[f.event_id])).rows[0];if(!row)return;
      const resolved=await resolveMetaSubmission(c,{...row.payload,time:new Date(row.confirmed_at).toISOString()});
      await c.query(`INSERT INTO ad_conversion_outbox(event_id,platform,payload,created_at) VALUES($1,'meta',$2::jsonb,$3)
        ON CONFLICT DO NOTHING`,[resolved.id,JSON.stringify(resolved),resolved.time]);
      await c.query('DELETE FROM forecast_meta_contacts WHERE event_id=$1',[row.event_id]);
    });
    // Legacy queued handoffs keep their original identity and receipt.
    await this.db.query(`WITH batch AS (
      SELECT f.event_id FROM forecast_meta_contacts f
      WHERE NOT (f.payload ? 'submissionId') AND NOT EXISTS (SELECT 1 FROM ad_conversion_outbox q WHERE q.event_id=f.event_id AND q.platform='meta'
        AND q.status IN ('pending','processing'))
      ORDER BY f.confirmed_at LIMIT 50 FOR UPDATE SKIP LOCKED
    ), moved AS (
      DELETE FROM forecast_meta_contacts f USING batch WHERE f.event_id=batch.event_id
      RETURNING f.event_id,f.payload,f.confirmed_at
    )
    INSERT INTO ad_conversion_outbox (event_id,platform,payload,created_at)
      SELECT event_id,'meta',payload || jsonb_build_object('time',confirmed_at),confirmed_at FROM moved
    ON CONFLICT (event_id,platform) DO UPDATE SET payload=EXCLUDED.payload,
      created_at=EXCLUDED.created_at,status='pending',attempts=0,next_attempt=NOW(),receipt=NULL,error_code=NULL
      WHERE ad_conversion_outbox.status='skipped' AND ad_conversion_outbox.error_code='NO_MATCH_IDENTIFIERS'`);
  }
  async finish(row, status, receipt = null, error = null) {
    await this.db.query(`UPDATE ad_conversion_outbox SET status=$3,receipt=COALESCE($4,receipt),error_code=$5,
      next_attempt=NOW()+($6 * INTERVAL '1 second') WHERE event_id=$1 AND platform=$2`,
      [row.event_id,row.platform,status,receipt,error,Math.min(3600,30*2**Math.min(row.attempts,7))]);
  }
  async repairUnmatchedMeta(event) {
    if(!event?.attribution?.fbc||event.attribution?.consent?.adUserData==='denied')return false;
    const {rows}=await this.db.query(`UPDATE ad_conversion_outbox SET payload=$2::jsonb,status='pending',attempts=0,next_attempt=NOW(),error_code=NULL
      WHERE event_id=$1 AND platform='meta' AND status='skipped' AND error_code='NO_MATCH_IDENTIFIERS' AND created_at>NOW()-INTERVAL '6 days' RETURNING event_id`,[event.id,JSON.stringify(event)]);
    return rows.length===1;
  }
}
export function trackingStatus(env, durable) {
  const meta = !!(env.META_PIXEL_ID && env.META_CAPI_ACCESS_TOKEN && env.META_API_VERSION);
  const google = !!(env.GOOGLE_ADS_CUSTOMER_ID && env.GOOGLE_ADS_CONVERSION_ACTION_ID && env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET && env.GOOGLE_OAUTH_REFRESH_TOKEN);
  const tiktok = !!(env.TIKTOK_CRM_EVENT_SET_ID && env.TIKTOK_CRM_ACCESS_TOKEN);
  const openaiAds = !!(env.OPENAI_ADS_CAPI_KEY && env.OPENAI_ADS_CAPI_KEY !== '<API-KEY>');
  return {version:4,openaiAdsConfigured:openaiAds,openaiAdsEvent:'registration_completed',tiktokConfigured:tiktok,tiktokPixelConfigured:!!env.TIKTOK_PIXEL_ID,tiktokWebTokenConfigured:!!env.TIKTOK_EVENTS_ACCESS_TOKEN,tiktokCrmIdConfigured:!!env.TIKTOK_CRM_EVENT_SET_ID,tiktokCrmTokenConfigured:!!env.TIKTOK_CRM_ACCESS_TOKEN,tiktokEvent:'TelegramContactShared',googleValidationLinks:true,enabled:env.ADS_CONVERSIONS_ENABLED==='true',durable,sendpulseAuthenticated:!!env.SENDPULSE_TRACKING_SECRET,metaConfigured:meta,googleConfigured:google,
    ready:env.ADS_CONVERSIONS_ENABLED==='true' && durable && !!env.SENDPULSE_TRACKING_SECRET && (meta||google||tiktok||openaiAds)};
}
export function createConversionWorker({outbox,env=process.env,fetchFn=fetch}) {
  let running=false, oauth=null;
  const request = async (url,options) => {
    const response = await fetchFn(url,{...options,signal:AbortSignal.timeout(12000)});
    const data = await response.json();
    if (!response.ok || data.error) throw new Error('HTTP_'+response.status);
    return data;
  };
  const googleToken = async () => {
    if (oauth && oauth.expires>Date.now()+60000) return oauth.token;
    const data = await request('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:env.GOOGLE_OAUTH_CLIENT_ID,client_secret:env.GOOGLE_OAUTH_CLIENT_SECRET,refresh_token:env.GOOGLE_OAUTH_REFRESH_TOKEN,grant_type:'refresh_token'}).toString()});
    if (!data.access_token) throw new Error('OAUTH_TOKEN_MISSING');
    oauth={token:data.access_token,expires:Date.now()+Number(data.expires_in||3600)*1000};
    return oauth.token;
  };
  return async function tick() {
    if (running || !outbox || !trackingStatus(env,true).ready) return;
    running=true;
    try {
      for (const platform of ['meta','google','tiktok','openaiAds']) {
        const status=trackingStatus(env,true);
        if (!status[platform+'Configured']) continue;
        if (platform==='meta' && outbox.importForecastMeta) {
          try { await outbox.importForecastMeta(env.META_PIXEL_ID, Boolean(env.META_TEST_EVENT_CODE)); }
          catch { console.warn('Forecast Meta contact queue temporarily unavailable'); }
        }
        const row=await outbox.claim(platform);
        if (!row) continue;
        try {
          if (platform==='google' && row.receipt) {
            const token=await googleToken();
            const result=await request('https://datamanager.googleapis.com/v1/requestStatus:retrieve?requestId='+encodeURIComponent(row.receipt),{headers:{Authorization:'Bearer '+token}});
            const states=result.requestStatusPerDestination || [];
            const failed=states.some(s=>['FAILED','PARTIAL_SUCCESS'].includes(s.requestStatus));
            const done=states.length>0 && states.every(s=>s.requestStatus==='SUCCESS');
            await outbox.finish(row,failed?'failed':done?'sent':'processing',row.receipt,failed?'GOOGLE_PROCESSING_FAILED':null);
            continue;
          }
          if (Date.now()-Date.parse(row.payload.time)>6*86400000) {await outbox.finish(row,'expired',null,'EVENT_TOO_OLD');continue;}
          const payload=platform==='meta'?metaPayload(row.payload,env):platform==='google'?googlePayload(row.payload,env):platform==='tiktok'?tiktokPayload(row.payload,env):openaiAdsPayload(row.payload);
          if (!payload) {await outbox.finish(row,'skipped',null,'NO_MATCH_IDENTIFIERS');continue;}
          if (platform==='meta') {
            const data=await request(`https://graph.facebook.com/${env.META_API_VERSION}/${env.META_PIXEL_ID}/events`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+env.META_CAPI_ACCESS_TOKEN},body:JSON.stringify(payload)});
            if (data.events_received!==1) throw new Error('META_NOT_ACCEPTED');
            await outbox.finish(row,env.META_TEST_EVENT_CODE?'test_sent':'sent',data.fbtrace_id||null);
            console.info(row.payload.product==='kpi_calculator'?(env.META_TEST_EVENT_CODE?'Forecast Meta test Lead accepted':'Forecast Meta Lead accepted'):(env.META_TEST_EVENT_CODE?'AI Visibility Meta test Lead accepted':'AI Visibility Meta Lead accepted'));
          } else if (platform==='openaiAds') {
            const pixelId=env.OPENAI_ADS_PIXEL_ID || '13yVDCfoMVdBGt918mtSms';
            const response=await fetchFn('https://bzr.openai.com/v1/events?pid='+encodeURIComponent(pixelId),{
              method:'POST',signal:AbortSignal.timeout(12000),
              headers:{'Content-Type':'application/json',Authorization:'Bearer '+env.OPENAI_ADS_CAPI_KEY},body:JSON.stringify(payload)
            });
            if (!response.ok) throw new Error('HTTP_'+response.status);
            const body=await response.text();
            if (body.trim()) {
              let data;try {data=JSON.parse(body);} catch {throw new Error('OPENAI_ADS_INVALID_RESPONSE');}
              if (data.error || data.errors?.length || data.success===false) throw new Error('OPENAI_ADS_REJECTED');
            }
            await outbox.finish(row,'sent');
            console.info('OpenAI Ads conversion accepted');
          } else if (platform==='tiktok') {
            const data=await request('https://business-api.tiktok.com/open_api/v1.3/event/track/',{method:'POST',headers:{'Content-Type':'application/json','Access-Token':env.TIKTOK_CRM_ACCESS_TOKEN},body:JSON.stringify(payload)});
            if (data.code!==0) throw new Error('TIKTOK_API_'+(Number.isInteger(data.code)?data.code:'INVALID_RESPONSE'));
            await outbox.finish(row,'sent',data.request_id||null);
            console.info('TikTok CRM conversion accepted');
          } else {
            const token=await googleToken();
            const data=await request('https://datamanager.googleapis.com/v1/events:ingest',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(payload)});
            if (!data.requestId) throw new Error('GOOGLE_RECEIPT_MISSING');
            await outbox.finish(row,payload.validateOnly ? 'validated' : 'processing',data.requestId);
          }
        } catch(error) {
          const code=/^(HTTP_\d+|META_NOT_ACCEPTED|GOOGLE_RECEIPT_MISSING|OAUTH_TOKEN_MISSING|OPENAI_ADS_INVALID_RESPONSE|OPENAI_ADS_REJECTED|TIKTOK_API_(?:-?\d+|INVALID_RESPONSE))$/.test(error.message)?error.message:'DELIVERY_ERROR';
          if (platform==='openaiAds') console.warn('OpenAI Ads conversion delivery:',code);
          if (platform==='tiktok') console.warn('TikTok CRM conversion delivery:',code);
          await outbox.finish(row,row.attempts>=12?'failed':row.receipt?'processing':'pending',row.receipt,code);
        }
      }
    } finally {running=false;}
  };
}
