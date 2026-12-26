// @ts-nocheck
// Finanças: função única do servidor (Supabase Edge Function "financas"). Precisa de "Verify JWT" desligado.
//   POST ?t=<token>  -> regista uma compra do Apple Pay ou um MB WAY: {merchant, amount, card} (JSON, formulário ou parâmetros)
//                     &conta=<id> diz de que conta é o cartão (os cartões podem ter todos o mesmo nome na Carteira)
//   GET  ?key        -> chave pública para ativar notificações
//   POST ?test       -> notificação de teste para quem tem sessão iniciada
//   POST ?run        -> envia os avisos em atraso que a app deixou marcados e atualiza o banco (chamado pelo cron de hora a hora)
//   POST ?bk=key|start|status|sync|off -> ligação ao banco pela Enable Banking, para quem tem sessão iniciada
//   GET  /banco?code&state             -> regresso do banco depois de autorizares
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
  // conta: a do endereço (cada cartão tem a sua automação); senão, a que escolheste para este cartão em Ajustes; senão, uma conta com o nome dentro do nome do cartão; senão, a pessoal
  const want = accounts.some(a => a.id === str(p.conta).trim()) ? str(p.conta).trim() : '';
  let acc = want || cm[card] || (accounts.find(a => a.name && a.type === 'corrente' && nc.includes(norm(a.name).trim())) || {}).id || 'pessoal';
  if (!accounts.some(a => a.id === acc)) acc = 'pessoal';
  if (card && !want) await sb.from('fin_cards').upsert({ user_id: ap.user_id, name: card, seen_at: new Date().toISOString() });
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

// ---------- banco (Enable Banking) ----------
const EB = 'https://api.enablebanking.com';
const BANCO = { country: 'PT', re: /activo\s*bank/i };
const VOLTA = Deno.env.get('SUPABASE_URL') + '/functions/v1/financas/banco', PAGINA = SUBJECT + 'banco.html';
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = u => btoa(String.fromCharCode(...new Uint8Array(u))), unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const b64s = t => b64u(enc.encode(t));
class Aviso extends Error {}                                             // erros com texto para mostrar na app
async function quem(req) {
  const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const { data, error } = await sb.auth.getUser(jwt);
  if (error || !data.user) throw new Aviso('Sessão inválida. Entra outra vez na app.');
  return data.user.id;
}
// a chave do ficheiro .pem fica cifrada na base de dados com um segredo que só existe no servidor
const cofre = async () => crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', enc.encode('financas-banco|' + SKEY)), 'AES-GCM', false, ['encrypt', 'decrypt']);
async function cifrar(t) { const iv = crypto.getRandomValues(new Uint8Array(12)); return { iv: b64(iv), c: b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cofre(), enc.encode(t))) }; }
async function decifrar(o) { return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(o.iv) }, await cofre(), unb64(o.c))); }
function pemDer(pem) {
  const m = String(pem || '').match(/-----BEGIN (RSA )?PRIVATE KEY-----([\s\S]+?)-----END/);
  if (!m) throw new Aviso('Este ficheiro não é a chave. Escolhe o ficheiro .pem que a Enable Banking te deu.');
  const der = unb64(m[2].replace(/\s+/g, '')); if (!m[1]) return der;
  const len = n => n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];       // PKCS#1 -> PKCS#8
  const oct = [0x04, ...len(der.length), ...der], body = [0x02, 0x01, 0x00, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00, ...oct];
  return new Uint8Array([0x30, ...len(body.length), ...body]);
}
async function token(app, pem) {
  let k; try { k = await crypto.subtle.importKey('pkcs8', pemDer(pem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']); }
  catch (e) { if (e instanceof Aviso) throw e; throw new Aviso('Não consegui ler a chave deste ficheiro.'); }
  const t = Math.floor(Date.now() / 1000), h = b64s(JSON.stringify({ typ: 'JWT', alg: 'RS256', kid: app })) + '.' + b64s(JSON.stringify({ iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat: t - 5, exp: t + 1800 }));
  return h + '.' + b64u(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', k, enc.encode(h)));
}
async function chave(uid) {
  const { data, error } = await sb.from('app_secrets').select('v').eq('k', 'eb:' + uid).maybeSingle();
  if (error) throw new Error('app_secrets: ' + error.message);
  if (!data) return null;
  const o = JSON.parse(data.v); let pem; try { pem = await decifrar(o); } catch (_) { return null; }
  return { app: o.app, tk: await token(o.app, pem) };
}
// chamada à API; psu = cabeçalhos de quem está na app (sem eles o banco conta como atualização automática, com limite diário)
async function eb(k, path, { method = 'GET', body, psu } = {}) {
  const r = await fetch(EB + path, { method, headers: { Authorization: 'Bearer ' + k.tk, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(psu || {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = {}; try { j = t ? JSON.parse(t) : {}; } catch (_) {}
  if (r.ok) return j;
  const e = new Error(j.message || 'HTTP ' + r.status); e.status = r.status; e.code = j.error || ''; e.detail = typeof j.detail === 'string' ? j.detail : ''; throw e;
}
const psuDe = req => ({ 'Psu-Ip-Address': (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || '127.0.0.1', 'Psu-User-Agent': (req.headers.get('user-agent') || 'Mozilla/5.0').slice(0, 200) });
const EXP = /EXPIRED_SESSION|CLOSED_SESSION|REVOKED|SESSION_DOES_NOT_EXIST|UNAUTHORIZED_ACCESS/;
const erroTxt = e => e instanceof Aviso ? e.message : EXP.test(e.code || '') ? 'A autorização do banco terminou. Liga outra vez.' : e.code === 'ASPSP_RATE_LIMIT_EXCEEDED' || e.status === 429 ? 'O banco já não aceita mais atualizações por agora. Tenta daqui a umas horas.' : /^ASPSP_/.test(e.code || '') ? 'O ActivoBank não respondeu (' + e.code + '). Tenta mais tarde.' : 'A ligação ao banco falhou: ' + [e.code, e.message, e.detail].filter(Boolean).join(' · ').slice(0, 200);

async function bkKey(uid, b) {
  const app = String(b.app || '').trim().toLowerCase(), pem = String(b.pem || '');
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(app)) throw new Aviso('Falta o código da aplicação (é o nome do ficheiro .pem).');
  if (pem.length > 20000) throw new Aviso('Este ficheiro é grande de mais para ser a chave.');
  const k = { app, tk: await token(app, pem) }; let inf;
  try { inf = await eb(k, '/application'); } catch (e) { if (e.status === 401 || e.status === 403) throw new Aviso('A Enable Banking não reconheceu esta chave. Confirma que o ficheiro é o da aplicação que está ativa.'); throw e; }
  const urls = inf.redirect_urls || []; if (urls.length && !urls.includes(VOLTA)) throw new Aviso('Falta o endereço de regresso na aplicação da Enable Banking: ' + VOLTA);
  const { error } = await sb.from('app_secrets').upsert({ k: 'eb:' + uid, v: JSON.stringify({ app, ...(await cifrar(pem)) }) }, { onConflict: 'k' });
  if (error) throw new Error('app_secrets: ' + error.message);
  return bkStatus(uid);
}
async function bkStart(uid) {
  const k = await chave(uid); if (!k) throw new Aviso('Falta a chave .pem.');
  const l = (await eb(k, '/aspsps?country=' + BANCO.country + '&psu_type=personal')).aspsps || [], a = l.find(x => BANCO.re.test(x.name));
  if (!a) throw new Aviso('O ActivoBank não está disponível na Enable Banking neste momento.');
  const max = Math.min(+a.maximum_consent_validity || 90 * 86400, 180 * 86400) - 3600, state = crypto.randomUUID();
  const { error } = await sb.from('fin_bank').upsert({ user_id: uid, state, state_at: new Date().toISOString() }, { onConflict: 'user_id' }); if (error) throw new Error('fin_bank: ' + error.message);
  const r = await eb(k, '/auth', { method: 'POST', body: { access: { valid_until: new Date(Date.now() + max * 1000).toISOString(), balances: true, transactions: true }, aspsp: { name: a.name, country: a.country || BANCO.country }, state, redirect_url: VOLTA, psu_type: 'personal', language: 'pt' } });
  return { url: r.url };
}
const nib = iban => { const s = String(iban || '').replace(/\s+/g, ''); return /^PT50\d{21}$/.test(s) ? s.slice(12, 23) : s.slice(-11); };   // n.º de conta, como vem nos extratos
async function bkVolta(url, req) {
  const vai = (ok, m) => new Response(null, { status: 302, headers: { Location: PAGINA + '#' + (ok ? 'ok' : 'erro=' + encodeURIComponent(m || '')) } });
  const st = url.searchParams.get('state') || '', code = url.searchParams.get('code') || '', er = url.searchParams.get('error');
  if (!/^[0-9a-f-]{36}$/.test(st)) return vai(false, 'Endereço inválido.');
  const { data: b } = await sb.from('fin_bank').select('user_id,state_at,session_id').eq('state', st).maybeSingle();
  if (!b || Date.now() - Date.parse(b.state_at) > 3600000) return vai(false, 'Este pedido já não é válido. Volta à app e começa de novo.');
  await sb.from('fin_bank').update({ state: null }).eq('user_id', b.user_id);          // só serve uma vez
  if (er || !code) return vai(false, er === 'access_denied' ? 'A autorização foi cancelada.' : 'O banco não autorizou (' + String(er || 'sem código').slice(0, 60) + ').');
  try {
    const k = await chave(b.user_id), s = await eb(k, '/sessions', { method: 'POST', body: { code } });
    const accounts = (s.accounts || []).filter(a => a.uid && a.account_id && a.account_id.iban).map(a => ({ uid: a.uid, hash: a.identification_hash || '', num: nib(a.account_id.iban), nome: String(a.name || a.product || '').slice(0, 60), cur: a.currency || 'EUR' }));
    if (b.session_id && b.session_id !== s.session_id) eb(k, '/sessions/' + b.session_id, { method: 'DELETE' }).catch(() => {});
    const { error } = await sb.from('fin_bank').update({ session_id: s.session_id, valid_until: (s.access || {}).valid_until || null, accounts, last_error: null, last_sync: null, last_try: null }).eq('user_id', b.user_id); if (error) throw new Error(error.message);
    if (!accounts.length) return vai(false, 'O banco não devolveu nenhuma conta. Confirma que ligaste as contas na Enable Banking.');
    await bkSync(b.user_id, psuDe(req)).catch(e => console.warn('primeira leitura', e));
    return vai(true);
  } catch (e) { console.error(e); return vai(false, erroTxt(e)); }
}
const TIPOS = ['CLBD', 'ITBD', 'ITAV', 'CLAV', 'OPBD', 'XPCD'], DISP = ['ITAV', 'CLAV'];   // saldo contabilístico primeiro; o disponível já desconta as compras cativas
const dia = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
async function hash(s) { return b64u(await crypto.subtle.digest('SHA-256', enc.encode(s))).slice(0, 22); }
async function bkSync(uid, psu) {
  const { data: b } = await sb.from('fin_bank').select('*').eq('user_id', uid).maybeSingle();
  if (!b || !b.session_id) throw new Aviso('O banco ainda não está ligado.');
  await sb.from('fin_bank').update({ last_try: new Date().toISOString() }).eq('user_id', uid);
  const k = await chave(uid); if (!k) throw new Aviso('Falta a chave .pem.');
  const { data: us } = await sb.from('user_settings').select('data').eq('user_id', uid).maybeSingle(), set = (us && us.data) || {}, hoje = lisboa().slice(0, 10);
  const accounts = b.accounts || [], novos = [];
  try {
    for (const a of accounts) {
      const anc = ((set.accounts || []).find(x => x.number === a.num) || {}).anchor, base = a.ate ? dia(a.ate, -10) : anc && anc.d ? dia(anc.d, -30) : dia(hoje, -30), from = a.desde && a.desde < base ? a.desde : base, rows = [];   // desde: conferir movimentos mais antigos, uma vez, sem os juntar à app
      let ck = '', ate = a.fut === 'nao' ? '' : '&date_to=' + dia(hoje, 7);   // ao fim de semana e nos feriados o banco dá aos movimentos a data do dia útil seguinte: sem isto só vinham nesse dia
      const pede = () => eb(k, `/accounts/${a.uid}/transactions?date_from=${from < dia(hoje, -89) ? dia(hoje, -89) : from}${ate}${ck ? '&continuation_key=' + encodeURIComponent(ck) : ''}`, { psu });
      for (let i = 0; i < 30; i++) {
        let r;
        try { r = await pede(); if (ate && !i) a.fut = 'sim'; }
        catch (e) { if (!ate || i || e.status === 429 || e.code === 'ASPSP_RATE_LIMIT_EXCEEDED' || EXP.test(e.code || '')) throw e; console.warn('banco: date_to', e.code || e.status); ate = ''; r = await pede(); a.fut = 'nao'; }   // só desiste do prazo se o mesmo pedido passar sem ele
        rows.push(...(r.transactions || [])); ck = r.continuation_key || ''; if (!ck) break;
      }
      const vis = {}, out = [], pend = [];
      for (const t of rows) {
        const v = Math.abs(parseFloat((t.transaction_amount || {}).amount)), d = t.booking_date || t.value_date || t.transaction_date; if (!isFinite(v) || !v || !d) continue;
        const val = Math.round((t.credit_debit_indicator === 'DBIT' ? -v : v) * 100) / 100, rem = [].concat(t.remittance_information || []).map(x => String(x || '').trim()).filter(Boolean).join(' ');
        const n = (rem || (t[val < 0 ? 'creditor' : 'debtor'] || {}).name || (t.bank_transaction_code || {}).description || '').replace(/\s+/g, ' ').trim().slice(0, 200);
        if (t.status && t.status !== 'BOOK') { if (/^(PDNG|HOLD)$/.test(t.status)) pend.push({ d, a: val, n }); continue; }   // ainda não lançado: só para mostrar o que está cativo
        let ref = t.entry_reference ? String(t.entry_reference).slice(0, 80) : ''; if (!ref) { const c = d + '|' + val + '|' + n; vis[c] = (vis[c] || 0) + 1; ref = 'h' + await hash(c + '|' + vis[c]); }
        out.push({ user_id: uid, num: a.num, ref, d, a: val, n, done: from < base && d < base, info: { vd: t.value_date || null, td: t.transaction_date || null, tipo: (t.bank_transaction_code || {}).description || (t.bank_transaction_code || {}).code || null, cp: (t[val < 0 ? 'creditor' : 'debtor'] || {}).name || null, sd: (t.balance_after_transaction || {}).amount || null, mcc: t.merchant_category_code || null, er: !!t.entry_reference } });
      }
      const un = [...new Map(out.map(x => [x.ref, x])).values()];
      for (let i = 0; i < un.length; i += 400) { const { data, error } = await sb.from('fin_bank_tx').upsert(un.slice(i, i + 400), { onConflict: 'user_id,num,ref', ignoreDuplicates: true }).select('num,d,a,n'); if (error) throw new Error('fin_bank_tx: ' + error.message); novos.push(...(data || [])); }
      const bl = (await eb(k, `/accounts/${a.uid}/balances`, { psu })).balances || [], x = TIPOS.map(t => bl.find(q => q.balance_type === t)).find(Boolean) || bl[0];
      const cent = q => Math.round(parseFloat(q.balance_amount.amount) * 100) / 100, y = DISP.map(t => bl.find(q => q.balance_type === t)).find(Boolean);
      if (x) a.bal = { v: cent(x), d: hoje, t: x.balance_type, ...(y ? { av: cent(y) } : {}), at: new Date().toISOString() }; delete a.desde; a.pend = pend.slice(0, 60); a.st = rows.reduce((m, t) => (m[t.status || '-'] = (m[t.status || '-'] || 0) + 1, m), {}); a.tipos = bl.map(q => q.balance_type + ':' + q.balance_amount.amount).slice(0, 8);
      for (const q of un) if (!a.ate || q.d > a.ate) a.ate = q.d;
    }
    await sb.from('fin_bank').update({ accounts, last_sync: new Date().toISOString(), last_error: null }).eq('user_id', uid);
  } catch (e) { await sb.from('fin_bank').update({ accounts, last_error: (EXP.test(e.code || '') ? 'EXP ' : '') + erroTxt(e) }).eq('user_id', uid); throw e; }
  return { novos, set };
}
async function bkStatus(uid) {
  const [{ data: s }, { data: b }, { count }] = await Promise.all([sb.from('app_secrets').select('v').eq('k', 'eb:' + uid).maybeSingle(), sb.from('fin_bank').select('session_id,valid_until,accounts,last_sync,last_error').eq('user_id', uid).maybeSingle(), sb.from('fin_bank_tx').select('ref', { count: 'exact', head: true }).eq('user_id', uid).eq('done', false)]);
  const er = (b && b.last_error) || '';
  return { key: !!s, on: !!(b && b.session_id), exp: !!(b && b.session_id && (er.startsWith('EXP ') || (b.valid_until && Date.parse(b.valid_until) < Date.now()))), until: (b && b.valid_until) || null, sync: (b && b.last_sync) || null, err: er.replace(/^EXP /, ''), todo: count || 0, accounts: ((b && b.accounts) || []).map(a => ({ num: a.num, nome: a.nome, bal: a.bal || null, ate: a.ate || null, pend: a.pend || [] })) };
}
async function bkOff(uid) {
  const { data: b } = await sb.from('fin_bank').select('session_id').eq('user_id', uid).maybeSingle();
  if (b && b.session_id) { try { const k = await chave(uid); if (k) await eb(k, '/sessions/' + b.session_id, { method: 'DELETE' }); } catch (e) { console.warn('fechar sessão', e); } }
  await sb.from('fin_bank').delete().eq('user_id', uid); await sb.from('app_secrets').delete().eq('k', 'eb:' + uid); await sb.from('fin_bank_tx').delete().eq('user_id', uid).eq('done', false);
  return bkStatus(uid);
}
async function bk(req, op) {
  try {
    const uid = await quem(req), b = await req.json().catch(() => ({}));
    if (op === 'key') return json(await bkKey(uid, b));
    if (op === 'start') return json(await bkStart(uid));
    if (op === 'status') return json(await bkStatus(uid));
    if (op === 'off') return json(await bkOff(uid));
    if (op === 'sync') { const r = await bkSync(uid, psuDe(req)); return json({ ...(await bkStatus(uid)), novos: r.novos.length }); }
    return json({ error: 'Pedido desconhecido' }, 400);
  } catch (e) { if (!(e instanceof Aviso)) console.error(e); return json({ error: erroTxt(e) }, e instanceof Aviso ? 400 : 502); }
}
// de hora a hora: atualiza quem não é lido há mais de 6 h (o banco só aceita cerca de 4 leituras automáticas por dia)
async function bancoAuto() {
  const lim = new Date(Date.now() - 5.9 * 3600000).toISOString(), { data } = await sb.from('fin_bank').select('user_id,last_try,valid_until,last_error').not('session_id', 'is', null); let n = 0;
  for (const b of data || []) {
    const una = async (key, msg) => { const { data: i } = await sb.from('fin_sent').upsert({ user_id: b.user_id, k: key }, { onConflict: 'user_id,k', ignoreDuplicates: true }).select('k'); if (i && i.length) await avisar(b.user_id, msg); };
    const h = +lisboa().slice(11, 13);
    if (b.valid_until && h >= 10 && h < 22) { const f = Date.parse(b.valid_until) - Date.now(), dd = b.valid_until.slice(0, 10); if (f < 0) await una('bk0:' + dd, { title: 'A ligação ao banco terminou', body: 'Abre a app e autoriza outra vez no ActivoBank.', go: 'banco', tag: 'banco' }); else if (f < 7 * 86400000) await una('bk7:' + dd, { title: 'Renova a ligação ao banco', body: 'A autorização do ActivoBank acaba em ' + Math.ceil(f / 86400000) + ' dias.', go: 'banco', tag: 'banco' }); }
    if ((b.last_try && b.last_try > lim) || (b.last_error || '').startsWith('EXP ') || (b.valid_until && Date.parse(b.valid_until) < Date.now())) continue;
    try {
      const { novos, set } = await bkSync(b.user_id, null); n += novos.length;
      const N = set.notif || {}, ri = set.rulesIn || {}, sal = novos.find(t => t.a > 0 && dia(lisboa().slice(0, 10), -4) <= t.d && (/\b(vencimento|ordenado|salario)\b/.test(norm(t.n)) || Object.keys(ri).some(x => ri[x] === 'salario' && x.length > 3 && norm(t.n).includes(x))));
      if (sal && N.sal) await una('sal:' + sal.d + ':' + sal.a, { title: 'Ordenado recebido: ' + sal.a.toFixed(2).replace('.', ',') + ' €', body: 'Já está na tua conta. Abre a app para veres o mês atualizado.', go: '', tag: 'sal' });
    } catch (e) { console.warn('banco', String(e && e.message || e)); }
  }
  return n;
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const url = new URL(req.url), q = url.searchParams;
  try {
    if (url.pathname.endsWith('/banco')) return await bkVolta(url, req);
    if (q.has('bk') && req.method === 'POST') return await bk(req, q.get('bk'));
    if (q.has('key')) return json({ key: (await vapid()).pub });
    if (req.method !== 'POST') return txt('Usa POST.', 405);
    if (q.has('test')) return await teste(req);
    if (q.has('run')) { const r = await run(); return json({ ...r, banco: await bancoAuto() }); }
    return await compra(req, q.get('t') || '');
  } catch (e) { console.error(e); return txt('Erro: ' + (e && e.message || e), 500); }
});
