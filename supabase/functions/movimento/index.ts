// @ts-nocheck
// Finanças: recebe uma compra do Apple Pay (automação "Transação" dos Atalhos) e junta-a aos movimentos.
//   POST ?t=<token>  corpo JSON {merchant, amount, card}
// Precisa de "Verify JWT" desligado nesta função (o token no endereço é que a protege).
import { createClient } from 'npm:@supabase/supabase-js@2';

const SKEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || (() => { try { const k = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}'); return k.default || Object.values(k)[0]; } catch (_) { return ''; } })();
const sb = createClient(Deno.env.get('SUPABASE_URL'), SKEY, { auth: { persistSession: false } });
const txt = (s, status = 200) => new Response(s, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' } });

const norm = s => ' ' + String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9.&]+/g, ' ').trim() + ' ';
const ruleKey = n => norm(n).replace(/\d+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 28);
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
  const has = id => cats.some(c => c.id === id);
  const s = norm(n), s2 = s.replace(/\d+/g, ' ').replace(/\s+/g, ' ');
  for (const k in rules) { if (k.length > 2 && (s.includes(k) || s2.includes(k)) && has(rules[k])) return rules[k]; }
  for (const [id, ws] of SUBKW) if (has(id) && ws.some(w => s.includes(w))) return id;
  for (const id in KW) { const c = cats.find(x => x.id === id); if (!c || c.kind === 'inc') continue; if (KW[id].some(w => s.includes(w))) return id; }
  return null;
}

function hoje() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
function num(v) {
  if (typeof v === 'number') return v;
  let s = String(v ?? '').replace(/[^0-9,.\-]/g, '');
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (s.includes(',')) s = s.replace(',', '.');
  return parseFloat(s);
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return txt('', 204);
  if (req.method !== 'POST') return txt('Usa POST.', 405);
  const token = new URL(req.url).searchParams.get('t') || '';
  if (!/^[0-9a-f-]{36}$/i.test(token)) return txt('Link inválido.', 404);
  const { data: ap } = await sb.from('apple_pay').select('user_id').eq('token', token).maybeSingle();
  if (!ap) return txt('Link inválido.', 404);
  let p; try { p = await req.json(); } catch (_) { return txt('Não recebi dados.', 400); }
  const merchant = String(p.merchant || p.comerciante || '').trim().slice(0, 140);
  const amount = Math.abs(num(p.amount ?? p.montante));
  const card = String(p.card || p.cartao || '').trim();
  if (!merchant || !isFinite(amount) || amount <= 0) return txt('Faltam o comerciante ou o montante.', 400);

  const { data: st } = await sb.from('user_settings').select('data').eq('user_id', ap.user_id).maybeSingle();
  const set = (st && st.data) || {};
  // conta: tabela cardMap (nome do cartão -> id da conta) ou o nome de uma conta dentro do nome do cartão; senão, pessoal
  const accounts = set.accounts || [], cm = set.cardMap || {};
  const nc = norm(card);
  let acc = cm[card] || Object.entries(cm).find(([k]) => norm(k).trim() && nc.includes(norm(k).trim()))?.[1]
    || (accounts.find(a => a.name && nc.includes(norm(a.name).trim() ) && a.type === 'corrente') || {}).id || 'pessoal';
  if (!accounts.some(a => a.id === acc)) acc = 'pessoal';
  const A = accounts.find(a => a.id === acc);
  const cat = (A && A.budget === false) ? 'transf' : (autoCat(merchant, set) || 'outros');
  const id = 'ap-' + crypto.randomUUID().slice(0, 12);
  const date = hoje();

  // evita duplicar se o atalho correr duas vezes seguidas
  const { data: dup } = await sb.from('transactions').select('id').eq('user_id', ap.user_id).eq('date', date).eq('amount', -amount).eq('description', merchant).eq('source', 'bank').gte('created_at', new Date(Date.now() - 2 * 60000).toISOString()).limit(1);
  if (dup && dup.length) return txt('Já registado.');

  const { error } = await sb.from('transactions').insert({ id, user_id: ap.user_id, date, amount: -amount, category: cat, description: merchant, source: 'bank', account: acc });
  if (error) return txt('Não consegui guardar: ' + error.message, 500);
  const nome = (set.cats || []).find(c => c.id === cat);
  return txt(`${merchant}: ${amount.toFixed(2).replace('.', ',')} € · ${(A && A.name) || 'Pessoal'}${nome ? ' · ' + nome.name : ''}`);
});
