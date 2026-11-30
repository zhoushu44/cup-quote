/* 业务员业绩 · 独立页面（/sales/） */
'use strict';
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fm = x => isFinite(x) ? x.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
const fq = x => isFinite(x) ? Math.round(x).toLocaleString('zh-CN') : '—';
/* 大数简写：1.2万 / 3.5亿 */
const fw = x => {
  if (!isFinite(x)) return '—';
  if (Math.abs(x) >= 1e8) return (x / 1e8).toFixed(2).replace(/\.?0+$/, '') + '亿';
  if (Math.abs(x) >= 1e4) return (x / 1e4).toFixed(1).replace(/\.0$/, '') + '万';
  return Math.round(x).toLocaleString('zh-CN');
};
const ymNow = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
const ymLast = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
let cur = null, curMonth = '', details = [];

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

function markSeg() {
  $$('#segMonth button').forEach(b => {
    const m = b.dataset.month;
    const on = (m === '' && curMonth === '') || (m === 'cur' && curMonth === ymNow()) || (m === 'last' && curMonth === ymLast());
    b.classList.toggle('on', on);
  });
  const sel = $('#selMonth');
  const isOther = curMonth && curMonth !== ymNow() && curMonth !== ymLast();
  sel.classList.toggle('on', isOther);
  sel.value = isOther ? curMonth : '';
}

async function load(month) {
  curMonth = month || '';
  const r = await (await fetch('/api/sales' + (curMonth ? '?month=' + encodeURIComponent(curMonth) : ''), { cache: 'no-store' })).json();
  if (!r.ok) { toast(r.error || '读取失败'); return; }
  cur = r.report; details = cur.details || [];

  /* 月份下拉：只放非本月/上月的其它月份 */
  const sel = $('#selMonth');
  sel.innerHTML = '<option value="">更多月份…</option>' + (cur.months || []).filter(m => m !== ymNow() && m !== ymLast())
    .map(m => '<option value="' + m + '">' + m.replace('-', ' 年 ') + ' 月</option>').join('');
  markSeg();

  /* KPI */
  const t = cur.total;
  const n = cur.list.length;
  $('#kOrders').textContent = t.orders;
  $('#kQty').textContent = fw(t.qty);
  $('#kMoney').textContent = '¥' + fw(t.money);
  $('#kMen').textContent = n;
  $('#kOrdersSub').textContent = '本月下单成功的生产单';
  $('#kQtySub').textContent = fq(t.qty) + ' 只';
  $('#kMoneySub').textContent = '¥' + fm(t.money);
  $('#kMenSub').textContent = n ? '人均 ¥' + fm(t.money / n) : '';
  const top = cur.list[0];
  $('#rangeTip').textContent = curMonth ? ('统计区间：' + curMonth.replace('-', ' 年 ') + ' 月' + (top ? '　·　第一名 ' + top.saleMan + ' ¥' + fm(top.money) : '')) : ('统计区间：全部' + (top ? '　·　第一名 ' + top.saleMan + ' ¥' + fm(top.money) : ''));

  /* 排行 */
  const maxMoney = top ? Math.max(top.money, 1) : 1;
  $('#rankList').innerHTML = cur.list.map((row, i) => {
    const pct = t.money > 0 ? (row.money / t.money * 100) : 0;
    const fill = maxMoney > 0 ? Math.max(2, row.money / maxMoney * 100) : 0;
    const prods = Object.keys(row.products).sort((a, b) => row.products[b] - row.products[a]);
    const chips = prods.slice(0, 3).map(p => '<span class="tag">' + esc(p) + ' ' + fw(row.products[p]) + '只</span>').join('') + (prods.length > 3 ? '<span class="dim">+' + (prods.length - 3) + '</span>' : '');
    const cls = i === 0 ? ' top1' : i === 1 ? ' top2' : i === 2 ? ' top3' : '';
    return '<div class="rank-item' + cls + '">' +
      '<div class="rank-head"><div class="rank-no">' + (i + 1) + '</div>' +
      '<div class="avatar">' + esc((row.saleMan || '?').trim().charAt(0) || '?') + '</div>' +
      '<div><div class="rank-name">' + esc(row.saleMan) + '</div><div class="rank-sub">' + row.orders + ' 单 · ' + fq(row.qty) + ' 只 · 占比 ' + pct.toFixed(1) + '%</div></div>' +
      '<div class="rank-money"><b>¥' + fm(row.money) + '</b><small>业绩金额</small></div></div>' +
      '<div class="bar-track"><div class="bar-fill" style="width:' + fill.toFixed(1) + '%"></div></div>' +
      '<div class="rank-stats"><span>单数 <b>' + row.orders + '</b></span><span>只数 <b>' + fq(row.qty) + '</b></span><span>均价 <b>¥' + fm(row.orders ? row.money / row.orders : 0) + '</b>/单</span></div>' +
      (chips ? '<div class="rank-prods">' + chips + '</div>' : '') +
      '</div>';
  }).join('') || '<div class="empty">还没有下过生产单。报价单点「下单ERP」成功后会自动记进来。</div>';

  /* 产品分布 */
  const prods = {};
  cur.list.forEach(r => Object.keys(r.products).forEach(p => { prods[p] = (prods[p] || 0) + r.products[p]; }));
  const plist = Object.keys(prods).sort((a, b) => prods[b] - prods[a]);
  const card = $('#prodCard');
  if (plist.length) {
    card.style.display = '';
    const maxP = prods[plist[0]] || 1, sumP = plist.reduce((s, p) => s + prods[p], 0);
    $('#prodBars').innerHTML = plist.map(p =>
      '<div class="bar-row"><span title="' + esc(p) + '">' + esc(p) + '</span><div class="bar-track"><div class="bar-fill" style="width:' + (prods[p] / maxP * 100).toFixed(1) + '%"></div></div>' +
      '<span class="num">' + fw(prods[p]) + '只</span><span class="pct">' + (sumP ? (prods[p] / sumP * 100).toFixed(1) : 0) + '%</span></div>'
    ).join('');
  } else card.style.display = 'none';

  renderDetail($('#qDetail').value);
}

function renderDetail(q) {
  q = String(q || '').trim().toLowerCase();
  const rows = q ? details.filter(d => [d.saleMan, d.customer, d.no, d.erpCode, d.name, d.product, d.date].some(v => String(v || '').toLowerCase().indexOf(q) >= 0)) : details;
  $('#detailTip').textContent = q ? ('匹配 ' + rows.length + ' 条') : ('最近 ' + details.length + ' 条');
  $('#tblDetail tbody').innerHTML = rows.map(d =>
    '<tr><td class="dim">' + d.date + '</td><td><span class="pill man">' + esc(d.saleMan) + '</span></td>' +
    '<td>' + esc(d.name || '—') + '</td><td>' + esc(d.product) + '</td><td class="num">' + fq(d.qty) + '</td>' +
    '<td class="num money">¥' + fm(d.money) + '</td><td class="dim">' + esc(d.customer) + '</td><td class="dim">' + esc(d.no) + '<br><span class="code">' + esc(d.erpCode) + '</span></td></tr>'
  ).join('') || '<tr><td colspan="8" class="empty">没有明细</td></tr>';
}

/* 月份切换 */
$$('#segMonth button').forEach(b => b.addEventListener('click', () => {
  const m = b.dataset.month;
  load(m === 'cur' ? ymNow() : m === 'last' ? ymLast() : '');
}));
$('#selMonth').addEventListener('change', () => { if ($('#selMonth').value) load($('#selMonth').value); });
$('#qDetail').addEventListener('input', () => renderDetail($('#qDetail').value));

$('#btnCopy').addEventListener('click', () => {
  if (!cur) return;
  const t = cur.total;
  const title = '【业务员业绩】' + (curMonth ? curMonth.replace('-', '年') + '月' : '累计') + '　共 ' + t.orders + ' 单 · ' + fq(t.qty) + ' 只 · ¥' + fm(t.money);
  const lines = cur.list.map((r, i) => (i + 1) + '. ' + r.saleMan + '：' + r.orders + ' 单 · ' + fq(r.qty) + ' 只 · ¥' + fm(r.money) + '（' + (t.money ? (r.money / t.money * 100).toFixed(1) : 0) + '%）');
  copyText([title].concat(lines).join('\n'), '业绩汇总已复制');
});

$('#btnCsv').addEventListener('click', () => {
  if (!details.length) { toast('没有明细'); return; }
  const head = ['日期', '业务员', '报价单', 'ERP单号', '订单名', '产品', '数量', '金额', '客户'];
  const rows = details.map(d => [d.date, d.saleMan, d.no, d.erpCode, d.name, d.product, d.qty, d.money, d.customer]
    .map(v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"').join(','));
  const blob = new Blob(['\ufeff' + head.join(',') + '\r\n' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '业务员业绩明细_' + (curMonth || '全部') + '.csv';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

load('');
