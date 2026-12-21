/* 生产排单看板：只读展示报价系统已下到 ERP 的生产单。 */
'use strict';

const $ = selector => document.querySelector(selector);
const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CRAFTS = [
  { id: 'print', name: '印刷' }, { id: 'foil', name: '烫金' }, { id: 'hydraulic', name: '液压 / 压纹' },
  { id: 'gloss', name: '上光' },
  { id: 'uv', name: 'UV' }, { id: 'film', name: '覆膜 / 光膜' }, { id: 'diecut', name: '模切' },
  { id: 'waste', name: '清废' }, { id: 'shelf', name: '上架' }, { id: 'forming', name: '成型' },
  { id: 'other', name: '未识别工艺' }
];
const STAGES = { 0: '待接单', 15: '设计分配', 20: '定稿', 25: '审核', 30: '组版', 40: '外发', 50: '印刷', 53: '上光', 54: '液压', 60: '覆膜', 70: 'UV', 90: '烫金', 100: '压纹', 150: '模切', 200: '清废', 250: '上架', 600: '成型' };
const state = { list: [], filter: 'all', search: '', refreshMs: 300000, timer: null, inFlight: false, erpUrl: '' };

function timeText(value) {
  if (!value) return '未填交期';
  const d = new Date(String(value).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 10);
  return d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
}
function timestamp(value) {
  const n = new Date(String(value || '').replace(' ', 'T')).getTime();
  return Number.isFinite(n) ? n : 0;
}
function dueClass(value) {
  const d = timestamp(value);
  if (!d) return '';
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return d < today.getTime() ? 'overdue' : (d - today.getTime() < 3 * 86400000 ? 'soon' : '');
}
function imageUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw, state.erpUrl || window.location.origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    const erpHost = new URL(state.erpUrl || window.location.origin).hostname.toLowerCase();
    const imageHost = url.hostname.toLowerCase();
    const erpDomain = erpHost.split('.').slice(-2).join('.');
    return imageHost === erpHost || imageHost.endsWith('.' + erpDomain) ? url.href : '';
  } catch (error) { return ''; }
}
function fmtQty(n) { return (Number(n) || 0).toLocaleString('zh-CN'); }
function getCraftName(id) { return (CRAFTS.find(x => x.id === id) || {}).name || '未识别工艺'; }
function displayCrafts(order) { return order.craftIds && order.craftIds.length ? order.craftIds : ['other']; }
function filteredList() {
  const word = state.search.trim().toLocaleLowerCase();
  return state.list.filter(order => {
    if (state.filter !== 'all' && displayCrafts(order).indexOf(state.filter) < 0) return false;
    if (!word) return true;
    return [order.name, order.code, order.customer, order.product, order.mainOrderInfo, order.processInfo]
      .join(' ').toLocaleLowerCase().indexOf(word) >= 0;
  });
}
function orderCard(order) {
  const src = imageUrl(order.image);
  const crafts = displayCrafts(order).map(id => '<span class="craft-chip ' + esc(id) + '">' + esc(getCraftName(id)) + '</span>').join('');
  const image = src
    ? '<a class="layout-thumb" href="' + esc(src) + '" target="_blank" rel="noopener noreferrer" title="新窗口查看版面图"><img src="' + esc(src) + '" loading="lazy" alt="' + esc(order.name) + ' 版面图" onerror="this.closest(\'.layout-thumb\').classList.add(\'missing\');this.remove()"><span class="thumb-zoom">查看</span></a>'
    : '<div class="layout-thumb missing"><span class="no-image">暂无<br>版面图</span></div>';
  const details = [order.processInfo ? '工序：' + order.processInfo : '', order.mainOrderInfo ? '版面要求：' + order.mainOrderInfo : ''].filter(Boolean);
  const note = details.join('；').replace(/[;；]+/g, ' · ');
  return '<article class="order-card">' + image +
    '<div class="order-main"><div class="order-top"><span class="order-no">' + esc(order.code || 'ERP #' + order.id) + '</span>' +
    '<span class="stage-pill s' + Number(order.status) + '">' + esc(order.statusName || STAGES[order.status] || '待排') + '</span></div>' +
    '<h3 title="' + esc(order.name) + '">' + esc(order.name) + '</h3>' +
    '<div class="order-meta"><span>' + esc(order.customer || '客户未填') + '</span><b>·</b><span>' + esc(order.product || '规格未填') + '</span><b>·</b><span>' + esc(order.structure || '纸杯') + '</span></div>' +
    '<div class="order-facts"><span>数量 <b>' + fmtQty(order.qty) + ' 只</b></span><span class="delivery ' + dueClass(order.deliverTime) + '">交期 <b>' + esc(timeText(order.deliverTime)) + '</b></span></div>' +
    '<div class="craft-list">' + crafts + '</div>' +
    (note ? '<p class="layout-note" title="' + esc(note) + '">' + esc(note) + '</p>' : '') +
    '</div></article>';
}
function renderFilters() {
  const counts = {};
  state.list.forEach(order => displayCrafts(order).forEach(id => { counts[id] = (counts[id] || 0) + 1; }));
  const list = [{ id: 'all', name: '全部工艺', count: state.list.length }]
    .concat(CRAFTS.filter((c, i, all) => counts[c.id] && all.findIndex(x => x.id === c.id) === i).map(c => ({ id: c.id, name: c.name, count: counts[c.id] })));
  $('#craftFilters').innerHTML = list.map(item => '<button type="button" class="filter-btn ' + (state.filter === item.id ? 'active' : '') + '" data-filter="' + esc(item.id) + '">' + esc(item.name) + '<b>' + item.count + '</b></button>').join('');
}
function renderSummary(list, fullList) {
  const source = Array.isArray(fullList) ? fullList : list;
  $('#totalCount').textContent = source.length.toLocaleString('zh-CN');
  $('#imageCount').textContent = source.filter(x => !!imageUrl(x.image)).length.toLocaleString('zh-CN');
  const next = source.filter(x => timestamp(x.deliverTime)).slice().sort((a, b) => timestamp(a.deliverTime) - timestamp(b.deliverTime))[0];
  $('#nextDue').textContent = next ? timeText(next.deliverTime) : '—';
  $('#dueHint').textContent = next ? next.name : '暂无交期';
  const counts = {};
  source.forEach(x => { counts[x.statusName] = (counts[x.statusName] || 0) + 1; });
  const top = Object.keys(counts).sort((a, b) => counts[b] - counts[a]).slice(0, 2);
  $('#stageSummary').textContent = top.length ? top.map(x => counts[x] + ' 单' + x).join(' · ') : '—';
}
function renderOrders() {
  const list = filteredList();
  renderSummary(list, state.list);
  renderFilters();
  $('#boardHint').textContent = state.filter === 'all'
    ? '先按工艺筛选；规格自动聚到 7 盎司、9 盎司等组，版面图可点开放大。'
    : getCraftName(state.filter) + '：共 ' + list.length + ' 单，按盎司规格归类；点版面图可单独查看。';
  if (!state.list.length) {
    $('#queueGroups').innerHTML = '<div class="empty"><span class="empty-icon">▤</span><b>当前没有进行中的生产单</b><p>已下到 ERP、仍在设计 / 审核 / 组版 / 印刷 / 烫金 / 液压等生产阶段的单会出现在这里。</p></div>';
    return;
  }
  if (!list.length) {
    $('#queueGroups').innerHTML = '<div class="empty"><span class="empty-icon">⌕</span><b>没有匹配的订单</b><p>换个搜索词，或切回「全部工艺」。</p></div>';
    return;
  }
  const groups = {};
  list.forEach(order => { (groups[order.sizeGroup || '其他规格'] || (groups[order.sizeGroup || '其他规格'] = [])).push(order); });
  const ordered = Object.keys(groups).sort((a, b) => {
    const na = Number((a.match(/\d+(?:\.\d+)?/) || [])[0]) || 999;
    const nb = Number((b.match(/\d+(?:\.\d+)?/) || [])[0]) || 999;
    return na - nb || a.localeCompare(b, 'zh-CN');
  });
  $('#queueGroups').innerHTML = ordered.map(size => {
    const rows = groups[size];
    const shown = rows.slice(0, 24);
    return '<section class="size-group"><header><h3>' + esc(size) + '</h3><span>' + rows.length + ' 单</span></header><div class="order-grid">' +
      shown.map(orderCard).join('') + '</div>' + (rows.length > shown.length ? '<button type="button" class="show-more" data-size="' + esc(size) + '">再看 24 单（剩 ' + (rows.length - shown.length) + ' 单）</button>' : '') + '</section>';
  }).join('');
}
function updateUpdatedText(data) {
  const el = $('#updatedText');
  if (data.syncing) { el.textContent = '正在从 ERP 同步…'; el.classList.add('busy'); return; }
  el.classList.remove('busy');
  if (data.error) { el.textContent = '刷新失败：' + data.error; el.classList.add('error'); return; }
  el.classList.remove('error');
  if (data.updatedAt) el.textContent = '最近更新 ' + new Date(data.updatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) + ' · 5分钟自动刷新';
  else el.textContent = '等待 ERP 数据';
}
function updateNotice(data) {
  const notice = $('#notice');
  if (data.error) {
    notice.textContent = 'ERP 同步失败，下面保留上次读取的 ' + state.list.length + ' 单：' + data.error;
    notice.className = 'notice warn';
    return;
  }
  notice.textContent = data.syncing
    ? '首次加载 / 更新中。这里显示近 ' + data.lookbackDays + ' 天内未完成、未作废的生产单，并按 ERP 当前工序归类；不会对 ERP 写入。'
    : '本次从 ERP 检查 ' + (Number(data.scanned) || 0) + ' 张单据；已完成和作废单不显示。实际排产、组版和工单下达仍在 ERP 工作台操作。';
  notice.className = 'notice';
}
async function load(force) {
  if (state.inFlight) return;
  if (state.timer) { window.clearTimeout(state.timer); state.timer = null; }
  state.inFlight = true;
  let nextDelay = state.refreshMs;
  const button = $('#refreshBtn');
  if (force) { button.disabled = true; button.textContent = '正在刷新…'; }
  try {
    const response = await fetch('/api/schedule' + (force ? '?refresh=1' : ''), { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || '接口返回异常');
    state.refreshMs = Number(data.refreshMs) || 300000;
    state.erpUrl = String(data.erpUrl || '').replace(/\/+$/, '');
    if (state.erpUrl) $('#erpLink').href = state.erpUrl + '/worder/workmanager';
    state.list = Array.isArray(data.list) ? data.list : [];
    renderOrders();
    updateUpdatedText(data);
    updateNotice(data);
    if (data.syncing) nextDelay = 2500;
  } catch (error) {
    updateUpdatedText({ error: error.message || '读取失败', syncing: false });
    $('#notice').textContent = '读不到 ERP 数据：' + (error.message || '请稍后重试');
    $('#notice').className = 'notice warn';
  } finally {
    state.inFlight = false;
    button.disabled = false;
    button.textContent = '↻ 立即刷新';
    if (state.timer) window.clearTimeout(state.timer);
    state.timer = window.setTimeout(() => load(false), nextDelay);
  }
}
$('#refreshBtn').addEventListener('click', () => load(true));
$('#searchInput').addEventListener('input', event => { state.search = event.target.value; renderOrders(); });
$('#craftFilters').addEventListener('click', event => {
  const btn = event.target.closest('[data-filter]');
  if (!btn) return;
  state.filter = btn.dataset.filter;
  renderOrders();
});
$('#queueGroups').addEventListener('click', event => {
  const btn = event.target.closest('[data-size]');
  if (!btn) return;
  const section = btn.closest('.size-group');
  const grid = section && section.querySelector('.order-grid');
  const rows = filteredList().filter(order => (order.sizeGroup || '其他规格') === btn.dataset.size);
  const shown = grid.querySelectorAll('.order-card').length;
  const next = rows.slice(shown, shown + 24);
  grid.insertAdjacentHTML('beforeend', next.map(orderCard).join(''));
  const remaining = rows.length - grid.querySelectorAll('.order-card').length;
  if (remaining > 0) btn.textContent = '再看 24 单（剩 ' + remaining + ' 单）';
  else btn.remove();
});
load(false);
