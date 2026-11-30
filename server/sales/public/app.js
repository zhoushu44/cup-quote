/* 业务员业绩 · 独立页面（/sales/） */
'use strict';
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fm = x => isFinite(x) ? x.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
const fq = x => isFinite(x) ? Math.round(x).toLocaleString('zh-CN') : '—';
let cur = null;

function toast(m) {
  const t = $('#toast'); t.textContent = m; t.classList.add('on');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('on'), 2600);
}
async function copyText(t, okMsg) {
  window.focus();
  try { await navigator.clipboard.writeText(t); toast(okMsg); return; } catch (e) { /* 降级 */ }
  try {
    var ta = document.createElement('textarea');
    ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    var done = document.execCommand('copy'); ta.remove();
    if (done) { toast(okMsg); return; }
  } catch (e) { /* 降级 */ }
  window.prompt('复制失败，请手动复制：', t);
}

async function load(month) {
  const r = await (await fetch('/api/sales' + (month ? '?month=' + encodeURIComponent(month) : ''), { cache: 'no-store' })).json();
  if (!r.ok) { toast(r.error || '读取失败'); return; }
  cur = r.report;
  const sel = $('#selMonth');
  const opts = ['<option value="">全部</option>'].concat((cur.months || []).map(m => '<option value="' + m + '"' + (m === cur.month ? ' selected' : '') + '>' + m.replace('-', ' 年 ') + ' 月</option>'));
  sel.innerHTML = opts.join('');
  const t = cur.total;
  $('#sumInfo').textContent = cur.month ? (cur.month.replace('-', ' 年 ') + ' 月：' + t.orders + ' 单 · ' + fq(t.qty) + ' 只 · ¥' + fm(t.money)) : ('累计：' + t.orders + ' 单 · ' + fq(t.qty) + ' 只 · ¥' + fm(t.money));
  $('#tblSales tbody').innerHTML = cur.list.map(row => {
    const pct = t.money > 0 ? (row.money / t.money * 100).toFixed(1) + '%' : '—';
    const prods = Object.keys(row.products).sort((a, b) => row.products[b] - row.products[a]).slice(0, 4)
      .map(p => esc(p) + ' ' + fq(row.products[p])).join('　');
    return '<tr><td><b>' + esc(row.saleMan) + '</b></td><td>' + row.orders + '</td><td>' + fq(row.qty) + '</td>' +
      '<td style="color:#b8860b;font-weight:600">¥' + fm(row.money) + '</td><td>' + pct + '</td><td class="dim">' + prods + '</td></tr>';
  }).join('') || '<tr><td colspan="6" class="dim">还没有下过生产单。报价单点「下单ERP」成功后会自动记进来。</td></tr>';
}

$('#selMonth').addEventListener('change', () => load($('#selMonth').value));

$('#btnCopy').addEventListener('click', () => {
  if (!cur) return;
  const t = cur.total;
  const lines = ['【业务员业绩】' + (cur.month ? cur.month.replace('-', '年') + '月' : '累计') + '　共 ' + t.orders + ' 单 · ' + fq(t.qty) + ' 只 · ¥' + fm(t.money)];
  cur.list.forEach((r, i) => lines.push((i + 1) + '. ' + r.saleMan + '：' + r.orders + ' 单 · ' + fq(r.qty) + ' 只 · ¥' + fm(r.money)));
  copyText(lines.join('\n'), '业绩汇总已复制');
});

$('#btnCsv').addEventListener('click', () => {
  if (!cur || !cur.details.length) { toast('没有明细'); return; }
  const head = ['日期', '业务员', '报价单', 'ERP单号', '订单名', '产品', '数量', '金额', '客户'];
  const rows = cur.details.map(d => [d.date, d.saleMan, d.no, d.erpCode, d.name, d.product, d.qty, d.money, d.customer]
    .map(v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"').join(','));
  const blob = new Blob(['\ufeff' + head.join(',') + '\r\n' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '业务员业绩明细_' + (cur.month || '全部') + '.csv';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

$('#btnDetail').addEventListener('click', () => {
  const card = $('#detailCard');
  if (card.style.display !== 'none') { card.style.display = 'none'; return; }
  $('#tblDetail tbody').innerHTML = (cur && cur.details || []).map(d =>
    '<tr><td>' + d.date + '</td><td>' + esc(d.saleMan) + '</td><td>' + esc(d.no) + '</td><td>' + esc(d.erpCode) + '</td>' +
    '<td>' + esc(d.name) + '</td><td>' + esc(d.product) + '</td><td>' + fq(d.qty) + '</td><td>¥' + fm(d.money) + '</td><td class="dim">' + esc(d.customer) + '</td></tr>'
  ).join('') || '<tr><td colspan="9" class="dim">没有明细</td></tr>';
  card.style.display = '';
});

load('');
