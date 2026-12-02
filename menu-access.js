// Telegram command visibility is per chat; SendPulse's persistent menu is global.
export function hasSharedContact(phone) {
 const digits=String(phone??'').replace(/\D/g,'');
 return digits.length>=10&&digits.length<=15&&!/^(\d)\1+$/.test(digits);
}
export function contactGate(base) {
 const caption='📄 Спочатку отримайте свій матеріал\n\nНатисніть «Поділитися контактом» під повідомленням. Після збереження номера надішлемо ваш звіт і відкриємо меню з іншими інструментами.';
 return {ok:true,tmMode:'contact',geoStep:'contact',tmCaption:caption,geoCaption:caption,tmImage:`${base}/geo-assets/report.jpg`,geoImageUrl:`${base}/geo-assets/report.jpg`};
}
export function createContactMenu(send,{now=Date.now,ttl=86400000}={}) {
 const synced=new Map();
 return async function sync(chatId,enabled,{force=false}={}) {
  chatId=String(chatId);
  if(!/^\d{4,20}$/.test(chatId)||typeof enabled!=='boolean')throw Error('Invalid menu recipient');
  const old=synced.get(chatId);
  if(!force&&old?.enabled===enabled&&now()-old.at<ttl)return {ok:true,enabled,cached:true};
  const scope={type:'chat',chat_id:chatId};
  const r=enabled?await send('setMyCommands',{scope,commands:[{command:'menu',description:'☰ Головне меню — інструменти, звіти та зв’язок'}]}):await send('deleteMyCommands',{scope});
  if(!r?.ok)throw Error('Telegram menu update failed');
  synced.set(chatId,{enabled,at:now()});
  return {ok:true,enabled};
 };
}
