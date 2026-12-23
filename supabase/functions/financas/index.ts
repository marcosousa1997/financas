// @ts-nocheck
// Finanças: função única do servidor (Supabase Edge Function "financas"). Precisa de "Verify JWT" desligado.
//   POST ?t=<token>  -> regista uma compra do Apple Pay ou um MB WAY: {merchant, amount, card} (JSON, formulário ou parâmetros)
//   GET  ?key        -> chave pública para ativar notificações
//   POST ?test       -> notificação de teste para quem tem sessão iniciada
//   POST ?run        -> envia os avisos em atraso que a app deixou marcados (chamado pelo cron de hora a hora)
import { createClient } from 'npm:@supabase/supabase-js@2';

// ---- Web Push (VAPID + aes128gcm, RFC 8291/8292) só com WebCrypto, sem dependências ----
const _te = new TextEncoder();
const b64u = buf => { let s = ''; for (const b of new Uint8Array(buf)) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const ub64 = s => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const r = atob(s), u = new Uint8Array(r.length); for (let i = 0; i < r.length; i++) u[i] = r.charCodeAt(i); return u; };
const juntar = (...a) => { const n = a.reduce((s, x) => s + x.length, 0), u = new Uint8Array(n); let o = 0; for (const x of a) { u.set(x, o); o += x.length; } return u; };
async function hmac(key, data) { const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); return new Uint8Array(await crypto.subtle.sign('HMAC', k, data)); }
// novas chaves VAPID: { pub (base64url, 65 bytes), jwk (privada) }
async function vapidGenerate() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return { pub: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)), jwk: await crypto.subtle.exportKey('jwk', kp.privateKey) };
}
async function vapidHeader(endpoint, vapid, subject) {
  const aud = new URL(endpoint).origin, exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const unsigned = b64u(_te.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))) + '.' + b64u(_te.encode(JSON.stringify({ aud, exp, sub: subject })));
  const key = await crypto.subtle.importKey('jwk', vapid.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, _te.encode(unsigned));
  return `vapid t=${unsigned}.${b64u(sig)}, k=${vapid.pub}`;
}
// cifra a mensagem para uma subscrição {endpoint, keys:{p256dh, auth}}
async function encryptPayload(sub, text) {
  const uaPub = ub64(sub.keys.p256dh), auth = ub64(sub.keys.auth);
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const prkKey = await hmac(auth, ecdh);
  const ikm = await hmac(prkKey, juntar(_te.encode('WebPush: info\0'), uaPub, asPub, new Uint8Array([1])));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, juntar(_te.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, juntar(_te.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const k = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, k, juntar(_te.encode(text), new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]);
  return juntar(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}
// envia; devolve o código HTTP (404/410 = subscrição já não existe)
async function sendPush(sub, payload, vapid, subject, ttl = 86400) {
  const body = await encryptPayload(sub, JSON.stringify(payload));
  const r = await fetch(sub.endpoint, { method: 'POST', body, headers: {
    'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(ttl), Urgency: 'high',
    Authorization: await vapidHeader(sub.endpoint, vapid, subject) } });
  return r.status;
}
const WEBPUSH = { b64u, ub64, vapidGenerate, vapidHeader, encryptPayload, sendPush };

const SUBJECT = 'https://marcosousa1997.github.io/financas/';
const SKEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || (() => { try { const k = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}'); return k.default || Object.values(k)[0]; } catch (_) { return ''; } })();
const sb = createClient(Deno.env.get('SUPABASE_URL'), SKEY, { auth: { persistSession: false } });
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
const txt = (s, status = 200) => new Response(s, { status, headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' } });
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });

// ---------- notificações ----------
let _vapid = null;
async function vapid() {
  if (_vapid) return _vapid;
  const { data, error } = await sb.from('app_secrets').select('v').eq('k', 'vapid').maybeSingle();
  if (error) throw new Error('app_secrets: ' + error.message);
  if (data) return (_vapid = JSON.parse(data.v));
  const v = await WEBPUSH.vapidGenerate();
  const { error: e1 } = await sb.from('app_secrets').upsert({ k: 'vapid', v: JSON.stringify(v) }, { onConflict: 'k', ignoreDuplicates: true });
  if (e1) throw new Error('app_secrets (gravar): ' + e1.message);
  const { data: d2 } = await sb.from('app_secrets').select('v').eq('k', 'vapid').maybeSingle();
  return (_vapid = JSON.parse(d2.v));
}
async function avisar(uid, msg, ttl = 86400) {
  const { data: subs } = await sb.from('fin_push').select('endpoint,sub').eq('user_id', uid);
  let n = 0; if (!subs || !subs.length) return { devices: 0, sent: 0 };
  const v = await vapid();
  for (const s of subs) {
    try { const st = await WEBPUSH.sendPush(s.sub, msg, v, SUBJECT, ttl);
      if (st === 404 || st === 410) await sb.from('fin_push').delete().eq('endpoint', s.endpoint); else if (st < 300) n++; }
    catch (e) { console.warn('push', String(e)); }
  }
  return { devices: subs.length, sent: n };
}
const lisboa = (d = new Date()) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Lisbon', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; };
// a app calcula os avisos (pagamentos, ordenado, fecho do mês) e deixa-os em settings.agenda: [{k, at, title, body, go}]
async function run() {
  const now = lisboa(), min = lisboa(new Date(Date.now() - 20 * 3600000));
  const { data: us, error } = await sb.from('user_settings').select('user_id,agenda:data->agenda');
  if (error) throw new Error(error.message);
  let sent = 0;
  for (const u of us || []) for (const a of Array.isArray(u.agenda) ? u.agenda : []) {
    if (!a || !a.k || !a.at || a.at > now || a.at < min) continue;
    const { data: ins } = await sb.from('fin_sent').upsert({ user_id: u.user_id, k: String(a.k).slice(0, 120) }, { onConflict: 'user_id,k', ignoreDuplicates: true }).select('k');
    if (!ins || !ins.length) continue;                                   // já tinha sido enviado
    sent += (await avisar(u.user_id, { title: String(a.title || 'Finanças').slice(0, 80), body: String(a.body || '').slice(0, 200), tag: a.k, go: String(a.go || '').slice(0, 60) })).sent;
  }
  await sb.from('fin_sent').delete().lt('sent_at', new Date(Date.now() - 90 * 86400000).toISOString());
  return { sent };
}
async function teste(req) {
  const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const { data, error } = await sb.auth.getUser(jwt);
  if (error || !data.user) return json({ error: 'Sessão inválida' }, 401);
  return json(await avisar(data.user.id, { title: 'Finanças', body: 'As notificações estão a funcionar neste dispositivo.', tag: 'teste' }, 600));
}

// ---------- compras ----------
const norm = s => ' ' + String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9.&]+/g, ' ').trim() + ' ';
const KW = {compras:['skrill','action ','www.amazon','radio popular','normal ','normalas'],desporto:['balizaslandia','padel','ginasio','decathlon'],credito:['dd abanca','prestacao credito'],super:['continente','pingo doce','lidl','aldi','intermarche','mercadona','minipreco','auchan','froiz','meu super','spar '],rest:['restaurante','sogenave','vending','frango','bodegao','churrasc',' bar ','padaria','palheiro velho','gertal','bosch security','rest ','mcdonald','burger king','telepizza','pizza','cafe','pastelaria','uber eats','glovo','bolt food','churrasqueira','tasca','snack'],carro:['tesla','viaverde','supercharger','galp','repsol','prio ','cepsa',' bp ','mobi.e','mobie','via verde','portagem','ionity','miio','parque','emel','oficina','pneu'],casa:['espaco casa','endesa','goldenergy','iberdrola','agua','indaqua','meo ','vodafone',' nos ','digi ','condominio','prestacao','renda','ikea','leroy','aki ','bricomarche'],bebe:['vertbaudet','moon baby','chicco','zippy','fraldas','dodot','mothercare','okaidi','bebe','baby'],saude:['farmacia','unilabs','well s ','clinica','hospital',' cuf ','lusiadas','dentista','wells','optica'],subs:['amazon prime','netflix','spotify','disney','hbo','apple.com','icloud','google','prime video','youtube','chatgpt','openai','anthropic','claude.ai'],lazer:['cinema','fnac','worten','steam','playstation','booking','airbnb','ryanair','easyjet',' tap ','ginasio'],roupa:[' hm ','primark','h&m','pull&bear','bershka','decathlon','sport zone','mango','massimo dutti'],salario:['vencimento','salario','ordenado'],transf:['transferencia','trf ','trf.','poupanca']};
const SUBKW = [['contas',['fatura meo','meo fatura','maria madalena','edp ','endesa','goldenergy','galp energia','aguas de','indaqua','nos comunicacoes','vodafone']],
  ['decor',['mysteryscopy','raposodia','rapsodia','espaco casa','zara home','jysk','casa tavira']],
  ['bric',['leroy','aki ','bricomarche','maxmat']],
  ['cantina',['bosch security','gertal']],
  ['cafe',['sogenave','cafetaria','padaria','pastelaria','doce custo','andre tiago','vicent bar','starbucks']],
  ['portag',['viaverde','via verde','brisa']],
  ['carreg',['tesla','supercharger','ionity','mobi.e','miio']],
  ['farm',['wells','farmacia']],
  ['consult',['lusiadas','unilabs','cuf ','hospital','clinica','germano de sousa','synlab']],
  ['eletr',['radio popular','worten','fnac','apple.com','pcdiga']]];
function autoCat(n, set) {
  const cats = (set && set.cats) || [], rules = (set && set.rules) || {};
  const c = id => cats.find(x => x.id === id), s = norm(n), s2 = s.replace(/\d+/g, ' ').replace(/\s+/g, ' ');
  let b = '';
  for (const k in rules) { const x = c(rules[k]); if (k.length > 2 && k.length > b.length && x && x.kind !== 'inc' && (s.includes(k) || s2.includes(k))) b = k; }
  if (b) return rules[b];
  for (const [id, ws] of SUBKW) if (c(id) && ws.some(w => s.includes(w))) return id;
  for (const id in KW) { const x = c(id); if (!x || x.kind === 'inc') continue; if (KW[id].some(w => s.includes(w))) return id; }
  return null;
}
// MB WAY: as regras por pessoa vêm do extrato ("trf mb way p joao carlos fer"); basta que o nome escrito caiba lá dentro
function catPessoa(nome, set) {
  const w = norm(nome).trim().split(' ').filter(x => x.length > 2), rules = (set && set.rules) || {};
  if (!w.length) return null;
  for (const k in rules) if (k.startsWith('trf mb way p ') && w.every((x, i) => k.includes(' ' + x) || (i && k.length >= 27))) return rules[k];
  return null;
}
function num(v) {
  if (typeof v === 'number') return v;
  if (v && typeof v === 'object') v = v.amount ?? v.value ?? Object.values(v)[0];
  let s = String(v ?? '').replace(/[^0-9,.\-]/g, '');
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (s.includes(',')) s = s.replace(',', '.');
  return parseFloat(s);
}
// moeda escrita no valor; vazio = euros (ou sem indicação)
function moeda(v) {
  const s = String(v && typeof v === 'object' ? JSON.stringify(v) : v ?? '').toUpperCase();
  if (/€|EUR/.test(s)) return '';
  const m = s.match(/\b(USD|GBP|CHF|BRL|JPY|SEK|NOK|DKK|PLN|CZK|HUF|CAD|AUD|MAD|TRY|CNY)\b/); if (m) return m[1];
  return /R\$/.test(s) ? 'BRL' : /\$/.test(s) ? 'USD' : /£/.test(s) ? 'GBP' : /¥/.test(s) ? 'JPY' : '';
}
const str = v => (v && typeof v === 'object') ? String(v.name ?? v.value ?? Object.values(v)[0] ?? '') : String(v ?? '');
async function lerDados(req) {
  const url = new URL(req.url), raw = await req.text().catch(() => '');
  let p = {};
  try { const j = JSON.parse(raw); if (j && typeof j === 'object') p = j; } catch (_) { try { p = Object.fromEntries(new URLSearchParams(raw)); } catch (_) {} }
  for (const [k, v] of url.searchParams) if (k !== 't' && p[k] == null) p[k] = v;
  const low = {}; for (const k in p) low[k.toLowerCase().trim()] = p[k];
  return { p: low, raw };
}
async function compra(req, token) {
  if (!/^[0-9a-f-]{36}$/i.test(token)) return txt('Link inválido.', 404);
  const { data: ap, error: apErr } = await sb.from('apple_pay').select('user_id').eq('token', token).maybeSingle();
  if (apErr) return txt('Erro na base de dados: ' + apErr.message, 500);
  if (!ap) return txt('Link inválido (vê o teu em Ajustes → Apple Pay).', 404);
  const { p, raw } = await lerDados(req);
  const card = str(p.card ?? p.cartao).trim().slice(0, 60), mbw = /mb\s*way/i.test(card);
  let merchant = str(p.merchant ?? p.comerciante ?? p.pessoa).trim().slice(0, 120);
  const val = p.amount ?? p.montante ?? p.quantia ?? p.valor, amount = Math.round(Math.abs(num(val)) * 100) / 100, cur = moeda(val);
  if (!merchant || !isFinite(amount) || amount <= 0) return txt('Faltam o comerciante ou o montante. Recebi: ' + (raw ? raw.slice(0, 120) : '(corpo vazio)'), 400);

  const { data: st } = await sb.from('user_settings').select('data').eq('user_id', ap.user_id).maybeSingle();
  const set = (st && st.data) || {}, accounts = set.accounts || [], cm = set.cardMap || {}, nc = norm(card);
  // conta: a que escolheste para este cartão em Ajustes; senão, uma conta com o nome dentro do nome do cartão; senão, a pessoal
  let acc = cm[card] || (accounts.find(a => a.name && a.type === 'corrente' && nc.includes(norm(a.name).trim())) || {}).id || 'pessoal';
  if (!accounts.some(a => a.id === acc)) acc = 'pessoal';
  if (card) await sb.from('fin_cards').upsert({ user_id: ap.user_id, name: card, seen_at: new Date().toISOString() });
  const A = accounts.find(a => a.id === acc);
  const cat = mbw ? (catPessoa(merchant, set) || 'outros') : (A && A.budget === false && !A.cash) ? 'transf' : (autoCat(merchant, set) || 'outros');
  if (mbw) merchant = 'MB WAY ' + merchant;
  const id = 'ap-' + crypto.randomUUID().slice(0, 12), date = lisboa().slice(0, 10), br = amount.toFixed(2).replace('.', ',');
  const note = cur ? `${br} ${cur} · confirmar em euros` : null;

  // evita duplicar se o atalho correr duas vezes seguidas
  const { data: dup } = await sb.from('transactions').select('id').eq('user_id', ap.user_id).eq('date', date).eq('amount', -amount).eq('description', merchant).eq('source', 'bank').gte('created_at', new Date(Date.now() - 2 * 60000).toISOString()).limit(1);
  if (dup && dup.length) return txt('Já registado.');
  const { error } = await sb.from('transactions').insert({ id, user_id: ap.user_id, date, amount: -amount, category: cat, description: merchant, source: 'bank', account: acc, note });
  if (error) return txt('Não consegui guardar: ' + error.message, 500);
  const nome = ((set.cats || []).find(c => c.id === cat) || {}).name || '', conta = (A && A.name) || 'Pessoal', vs = cur ? `${br} ${cur}` : `${br} €`;
  if (set.notif && set.notif.buy) await avisar(ap.user_id, { title: `${merchant} · ${vs}`, body: [nome, conta, cur ? 'confirma o valor em euros' : ''].filter(Boolean).join(' · '), tag: id, go: 'tx=' + id }, 3600);
  return txt(`${merchant}: ${vs} · ${conta}${nome ? ' · ' + nome : ''}`);
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const q = new URL(req.url).searchParams;
  try {
    if (q.has('key')) return json({ key: (await vapid()).pub });
    if (req.method !== 'POST') return txt('Usa POST.', 405);
    if (q.has('test')) return await teste(req);
    if (q.has('run')) return json(await run());
    return await compra(req, q.get('t') || '');
  } catch (e) { console.error(e); return txt('Erro: ' + (e && e.message || e), 500); }
});
