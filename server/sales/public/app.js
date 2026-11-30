/* 业务员业绩 · 独立页面（/sales/）
 * 数据源两种：erp = ERP 里全部生产单（含业务员在 ERP 手工开的，同步一次缓存 12 个月）
 *             local = 只统计报价系统里点「下单ERP」成功的单 */
'use strict';
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fm = x => isFinite(x) ? x.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
const fq = x => isFinite(x) ? Math.round(x).toLocaleString('zh-CN') : '—';
const fw = x => {
  if (!isFinite(x)) return '—';
  if (Math.abs(x) >= 1e8) return (x / 1e8).toFixed(2).replace(/\.?0+$/, '') + '亿';
  if (Math.abs(x) >= 1e4) return (x / 1e4).toFixed(1).replace(/\.0$/, '') + '万';
  return Math.round(x).toLocaleString('zh-CN');
};
const fmtTs = ts => ts ? new Date(ts).toLocaleString('zh-CN', { hour12: false }).slice(5, 16) : '';
const ymNow = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
const prevMonth = m => { const d = /^\d{4}-\d{2}$/.test(m || '') ? new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 2, 1) : null; return d ? (d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')) : ''; };
const ymLast = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
let cur = null, curMonth = ymNow(), curSrc = 'erp', details = [];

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
  $$('#segSrc button').forEach(b => b.classList.toggle('on', b.dataset.src === curSrc));
  const allBtn = $('#segMonth button[data-month=""]');
  allBtn.textContent = curSrc === 'erp' ? '全部月份' : '全部';
  allBtn.style.display = curSrc === 'erp' ? 'none' : '';      // ERP 源按月看，没有「全部」
  $$('#segMonth button').forEach(b => {
    const m = b.dataset.month;
    const on = (m === '' && curMonth === '') || (m === 'cur' && curMonth === ymNow()) || (m === 'last' && curMonth === ymLast());
    b.classList.toggle('on', on);
  });
  const sel = $('#selMonth');
  const isOther = curMonth && curMonth !== ymNow() && curMonth !== ymLast();
  sel.classList.toggle('on', isOther);
  if (isOther && sel.value !== curMonth) sel.value = curMonth;
  if (!isOther) sel.value = '';
}

async function load() {
  const mon = curSrc === 'erp' ? (curMonth || ymNow()) : curMonth;
  const q = curSrc === 'erp' ? ('src=erp&month=' + encodeURIComponent(mon)) : (mon ? 'month=' + encodeURIComponent(mon) : '');
  /* 环比：上一月的数据（服务端一起返回） */
  const pq = curSrc === 'erp' ? ('src=erp&month=' + encodeURIComponent(prevMonth(mon))) : (prevMonth(mon) ? 'month=' + encodeURIComponent(prevMonth(mon)) : '');
  const pr = prevMonth(mon) ? await (await fetch('/api/sales' + (pq ? '?' + pq : ''), { cache: 'no-store' })).json().catch(() => ({})) : {};
  const prev = (pr.ok && pr.report) || null;
  const r = await (await fetch('/api/sales' + (q ? '?' + q : ''), { cache: 'no-store' })).json();
  if (!r.ok) {
    cur = null; details = [];
    $('#rankList').innerHTML = '<div class="empty">' + esc(r.error || '读取失败') + (curSrc === 'erp' && /还没从 ERP 拉过/.test(r.error || '') ? '<br><button class="btn pri" style="margin-top:10px" onclick="document.getElementById(\'btnSync\').click()">同步 ' + esc(curMonth || ymNow()).replace('-', ' 年 ') + ' 月</button>' : '') + '</div>';
    $('#rangeTip').textContent = '';
    $('#rangeTip').textContent = '';
    ['kOrders', 'kQty', 'kMoney', 'kMen'].forEach(id => { $('#' + id).textContent = '—'; });
    ['kOrdersSub', 'kQtySub', 'kMoneySub', 'kMenSub'].forEach(id => { $('#' + id).textContent = ''; });
    markSeg();
    return;
  }
  cur = r.report; details = cur.details || [];
  markSeg();

  /* KPI */
  const t = cur.total;
  const n = cur.list.length;
  $('#kOrders').textContent = t.orders;
  $('#kQty').textContent = fw(t.qty);
  $('#kMoney').textContent = '¥' + fw(t.money);
  $('#kMen').textContent = n;
  /* 环比：上月有数才显示涨跌 */
  const delta = (now, before) => {
    if (!before || before <= 0) return '<span class="dim">上月无数据</span>';
    const pc = (now - before) / before * 100;
    if (Math.abs(pc) < 0.05) return '<span class="dim">与上月持平</span>';
    return pc > 0 ? '<span class="up">↑ ' + Math.abs(pc).toFixed(1) + '%</span>' : '<span class="down">↓ ' + Math.abs(pc).toFixed(1) + '%</span>';
  };
  const po = prev ? prev.total.orders : 0, pq2 = prev ? prev.total.qty : 0, pm2 = prev ? prev.total.money : 0;
  $('#kOrdersSub').innerHTML = (curSrc === 'erp' ? 'ERP 生产单（不含作废）　' : '报价系统下单成功的　') + delta(t.orders, po);
  $('#kQtySub').innerHTML = fq(t.qty) + ' 只　' + delta(t.qty, pq2);
  $('#kMoneySub').innerHTML = '¥' + fm(t.money) + '　' + delta(t.money, pm2);
  $('#kMenSub').textContent = n ? '人均 ¥' + fm(t.money / n) : '';
  const top = cur.list[0];
  const rangeName = curMonth ? curMonth.replace('-', ' 年 ') + ' 月' : '全部';
  let tip = '统计区间：' + rangeName + (top ? '　·　第一名 ' + top.saleMan + ' ¥' + fm(top.money) : '');
  if (curSrc === 'erp' && cur.syncedAt) tip += '　·　ERP 同步于 ' + fmtTs(cur.syncedAt);
  $('#rangeTip').textContent = tip;
  $('#rankTip').textContent = curSrc === 'erp' ? 'ERP 里全部生产单（不含作废）· 金额为订单金额' : '报价系统里「下单ERP」成功的单 · 金额为报价单合计';

  /* 排行 */
  const maxMoney = top ? Math.max(top.money, 1) : 1;
  const rangeName2 = curMonth ? curMonth.replace('-', '年') + '月' : '累计';
  const prevList = (prev && prev.list) || [];
  const prevRowMap = {};
  prevList.forEach(r => { prevRowMap[r.saleMan] = r; });
  const prevListLen = prevList.length;
  $('#rankList').innerHTML = cur.list.map((row, i) => {
    const pct = t.money > 0 ? (row.money / t.money * 100) : 0;
    const fill = maxMoney > 0 ? Math.max(2, row.money / maxMoney * 100) : 0;
    const prods = Object.keys(row.products).sort((a, b) => row.products[b] - row.products[a]);
    const chips = prods.slice(0, 3).map(p => '<span class="tag">' + esc(p) + ' ' + fw(row.products[p]) + '只</span>').join('') + (prods.length > 3 ? '<span class="dim">+' + (prods.length - 3) + '</span>' : '');
    const cls = i === 0 ? ' top1' : i === 1 ? ' top2' : i === 2 ? ' top3' : '';
    /* 复制用的一行业绩 */
    const line = '【业绩】' + rangeName2 + ' ' + row.saleMan + '：' + row.orders + ' 单 · ' + fq(row.qty) + ' 只 · ¥' + fm(row.money) + (pct ? '（占比 ' + pct.toFixed(1) + '%）' : '');
    const prevRow = prevRowMap[row.saleMan];
    const pd = prevRow && prevRow.money > 0 ? (row.money - prevRow.money) / prevRow.money * 100 : null;
    const prevTxt = prevRow && prevRow.money > 0
      ? '· 上月 ¥' + fw(prevRow.money) + ' ' + (Math.abs(pd) < 0.05 ? '持平' : (pd > 0 ? '<span class="up">↑' + Math.abs(pd).toFixed(1) + '%</span>' : '<span class="down">↓' + Math.abs(pd).toFixed(1) + '%</span>'))
      : (prevList.length ? '· 上月无单' : '');
    return '<div class="rank-item' + cls + '" data-copy="' + esc(line) + '">' +
      '<div class="rank-head"><div class="rank-no">' + (i + 1) + '</div>' +
      '<div class="rank-who"><div class="rank-name">' + esc(row.saleMan) + '</div><div class="rank-sub">' + row.orders + ' 单 · ' + fq(row.qty) + ' 只</div><div class="rank-prev">' + prevTxt + '</div></div>' +
      '<div class="rank-money"><b>¥' + fm(row.money) + '</b></div>' +
      '<button class="rank-copy" title="复制这位业务员的业绩" data-copy-btn>复制</button></div>' +
      '<div class="bar-track"><div class="bar-fill" style="width:' + fill.toFixed(1) + '%"></div></div>' +
      '<div class="rank-stats"><span>单数 <b>' + row.orders + '</b></span><span>只数 <b>' + fq(row.qty) + '</b></span><span>均价 <b>¥' + fm(row.orders ? row.money / row.orders : 0) + '</b>/单</span><span>占比 <b>' + pct.toFixed(1) + '%</b></span></div>' +
      (chips ? '<div class="rank-prods">' + chips + '</div>' : '') +
      '</div>';
  }).join('') || '<div class="empty">' + (curSrc === 'erp' ? '还没从 ERP 同步过，点右上角「同步 ERP」' : '还没有下过生产单。报价单点「下单ERP」成功后会自动记进来。') + '</div>';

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
  $('#detailTip').textContent = q ? ('匹配 ' + rows.length + ' 条') : ('共 ' + details.length + ' 条' + (details.length >= 2000 ? '（只显示最近 2000）' : ''));
  $('#tblDetail tbody').innerHTML = rows.map(d =>
    '<tr><td class="dim">' + d.date + '</td><td><span class="pill man">' + esc(d.saleMan) + '</span></td>' +
    '<td>' + esc(d.name || '—') + '</td><td>' + esc(d.product) + '</td><td class="num">' + fq(d.qty) + '</td>' +
    '<td class="num money">¥' + fm(d.money) + '</td><td class="dim">' + esc(d.customer) + '</td><td class="dim">' + esc(d.erpCode) + (d.no ? '<br><span class="code">' + esc(d.no) + '</span>' : '') + '</td></tr>'
  ).join('') || '<tr><td colspan="8" class="empty">没有明细</td></tr>';
}

/* 排行卡片上的「复制」：复制这位业务员的业绩一行 */
$('#rankList').addEventListener('click', e => {
  const btn = e.target.closest('[data-copy-btn]');
  if (!btn) return;
  const card = btn.closest('.rank-item');
  if (!card) return;
  copyText(card.dataset.copy, '已复制 ' + (card.querySelector('.rank-name') || {}).textContent + ' 的业绩');
});

/* 切换 */
$$('#segSrc button').forEach(b => b.addEventListener('click', () => { if (curSrc !== b.dataset.src) { curSrc = b.dataset.src; if (curSrc === 'erp' && !curMonth) curMonth = ymNow(); load(); } }));
$$('#segMonth button').forEach(b => b.addEventListener('click', () => {
  const m = b.dataset.month;
  /* ERP 源按月拉、按月看：不传就是本月；报价系统源可以看全部 */
  curMonth = m === 'cur' ? ymNow() : m === 'last' ? ymLast() : (curSrc === 'erp' ? ymNow() : '');
  load();
}));
$('#selMonth').addEventListener('change', () => { const v = $('#selMonth').value; if (v) { curMonth = v; load(); } });
$('#qDetail').addEventListener('input', () => renderDetail($('#qDetail').value));

/* 同步 ERP：只拉当前选中的月份；拉过的月份只拉新单，几秒钟 */
let pollT = 0;
async function pollSync() {
  clearTimeout(pollT);
  const r = await (await fetch('/api/sales/sync-progress', { cache: 'no-store' })).json();
  const s = r.state || {};
  const btn = $('#btnSync');
  if (!s.done && !s.idle) {
    btn.disabled = true; btn.textContent = '同步中…';
    $('#rangeTip').textContent = '正在从 ERP 拉 ' + String(s.month || '').replace('-', ' 年 ') + ' 月的生产单…已翻 ' + (s.pages || 0) + ' 页，新单 ' + (s.scanned || 0) + ' 条';
    pollT = setTimeout(pollSync, 1500);
    return;
  }
  btn.disabled = false; btn.textContent = '同步 ERP';
  if (s.error) { toast('同步失败：' + s.error); $('#rangeTip').textContent = ''; return; }
  if (s.result) {
    toast('同步完成：' + (s.result.fresh ? '拉了整月 ' : '新增 ') + s.result.added + ' 单，' + s.result.men + ' 位业务员');
    curMonth = s.month; curSrc = 'erp';
    load();
  }
}
$('#btnSync').addEventListener('click', async () => {
  const month = curMonth || ymNow();
  $('#rangeTip').textContent = '正在从 ERP 拉 ' + month.replace('-', ' 年 ') + ' 月的生产单…';
  $('#btnSync').disabled = true; $('#btnSync').textContent = '同步中…';
  try {
    const r = await (await fetch('/api/sales/sync-erp?month=' + encodeURIComponent(month), { cache: 'no-store' })).json();
    if (!r.ok) { toast(r.error || '同步失败'); $('#btnSync').disabled = false; $('#btnSync').textContent = '同步 ERP'; return; }
    pollSync();
  } catch (e) { toast('同步失败：' + e.message); $('#btnSync').disabled = false; $('#btnSync').textContent = '同步 ERP'; }
});

$('#btnCopy').addEventListener('click', () => {
  if (!cur) return;
  const t = cur.total;
  const title = '【业务员业绩】' + (curMonth ? curMonth.replace('-', '年') + '月' : '累计') + '　共 ' + t.orders + ' 单 · ' + fq(t.qty) + ' 只 · ¥' + fm(t.money);
  const lines = cur.list.map((r, i) => (i + 1) + '. ' + r.saleMan + '：' + r.orders + ' 单 · ' + fq(r.qty) + ' 只 · ¥' + fm(r.money) + '（' + (t.money ? (r.money / t.money * 100).toFixed(1) : 0) + '%）');
  copyText([title].concat(lines).join('\n'), '业绩汇总已复制');
});

$('#btnCsv').addEventListener('click', () => {
  if (!details.length) { toast('没有明细'); return; }
  const head = ['日期', '业务员', '订单名', '产品', '数量', '金额', '客户', 'ERP单号', '报价单'];
  const rows = details.map(d => [d.date, d.saleMan, d.name, d.product, d.qty, d.money, d.customer, d.erpCode, d.no]
    .map(v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"').join(','));
  const blob = new Blob(['\ufeff' + head.join(',') + '\r\n' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '业务员业绩明细_' + (curMonth || '全部') + '.csv';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

load();
