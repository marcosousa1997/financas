// Corre no GitHub Actions: vai buscar o fecho diário dos símbolos em quotes-config.json e grava quotes.json.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
const cfg = JSON.parse(readFileSync('quotes-config.json', 'utf8'));
const syms = [...new Set(Object.entries(cfg).filter(([k]) => !k.startsWith('_')).map(([, v]) => v.symbol || v.proxy).filter(Boolean))];
const old = existsSync('quotes.json') ? JSON.parse(readFileSync('quotes.json', 'utf8')) : { series: {} };
const out = { updated: new Date().toISOString(), assets: {}, series: { ...(old.series || {}) } };
for (const [isin, v] of Object.entries(cfg)) if (!isin.startsWith('_')) out.assets[isin] = v.symbol ? { symbol: v.symbol } : { proxy: v.proxy };
let ok = 0;
for (const s of syms) {
  for (const host of ['query1', 'query2']) {
    try {
      const r = await fetch(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(s)}?range=2y&interval=1d`, { headers: { 'User-Agent': 'Mozilla/5.0 (financas pessoais)' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json(), res = j.chart.result[0], ts = res.timestamp || [], cl = res.indicators.quote[0].close || [];
      const map = Object.fromEntries((out.series[s] || []).map(([d, c]) => [d, c]));
      ts.forEach((t, i) => { if (cl[i] != null) map[new Date(t * 1000).toISOString().slice(0, 10)] = Math.round(cl[i] * 1e4) / 1e4; });
      out.series[s] = Object.entries(map).sort(([a], [b]) => a.localeCompare(b)).slice(-800);
      console.log(s, 'ok', out.series[s].length, 'dias, último', out.series[s].at(-1));
      ok++; break;
    } catch (e) { console.warn(s, host, e.message); }
  }
}
for (const k of Object.keys(out.series)) if (!syms.includes(k)) delete out.series[k];
if (!ok && syms.length) { console.error('Nenhuma cotação obtida'); process.exit(1); }
writeFileSync('quotes.json', JSON.stringify(out));
