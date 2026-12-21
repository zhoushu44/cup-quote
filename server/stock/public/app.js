/* ============================================================
 * 纸库存 · 独立页面（/stock/）
 * 数据走 /api/stock/*；无登录（与报价系统同：内网使用）
 * ============================================================ */
'use strict';
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let rows = [];
let PAPER_CATALOG = [];

function toast(m) {
  const t = $('#toast'); t.textContent = m; t.classList.add('on');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('on'), 2600);
}
async function copyText(t, okMsg) {
    window.focus();
    try { await navigator.clipboard.writeText(t); toast(okMsg); return; } catch (e) { /* 未聚焦/无权限 → 降级 */ }
    try {
      var ta = document.createElement('textarea');
      ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      var done = document.execCommand('copy');
      ta.remove();
      if (done) { toast(okMsg); return; }
    } catch (e) { /* 继续降级 */ }
    window.prompt('复制失败，请手动复制：', t);
}

async function api(method, url, body) {
  const r = await fetch('/api/stock' + url, method === 'POST'
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }
    : { cache: 'no-store' });
  return r.json().catch(() => ({}));
}
const fmtDt = ts => ts ? new Date(ts).toLocaleString('zh-CN', { hour12: false }).slice(5, 16) : '';

const MAT_NAMES = { cupstock: '口杯纸', danlinmo: '单淋膜', shuanglinmo: '双淋膜', white: '白卡纸', gold: '金箔纸', silver: '银箔纸', foil: '铝箔纸', corr: '瓦楞纸', kraft: '牛皮纸', coated: '涂布纸' };
let SRV_MATS = [];                                        // 服务器名单（报价系统同步过来的，优先用）
const matName = b => {
  const hit = SRV_MATS.filter(x => x.base === b)[0];
  return (hit && hit.name) || MAT_NAMES[b] || b;
};

async function load() {
  const r = await api('GET', '/list');
  if (!r.ok) { $('#syncTip').textContent = '纸库存模块没有启动：' + (r.error || ''); return; }
  SRV_MATS = r.matNames || [];
  rows = r.list || [];
  const sync = r.autoSync || {};
  if (!sync.enabled) {
    $('#syncTip').textContent = 'ERP 自动同步未配置';
  } else if (sync.error) {
    $('#syncTip').textContent = '后台自动同步最近失败：' + sync.error;
  } else if (sync.lastAt && sync.lastResult) {
    const x = sync.lastResult;
    $('#syncTip').textContent = '后台自动同步 · 最近 ' + new Date(sync.lastAt).toLocaleString('zh-CN', { hour12: false }) +
      '：工单 ' + x.total + ' 张，新扣纸 ' + x.deducted + ' 张，已扣过跳过 ' + x.skipped + ' 张' + (x.voided ? '，作废 ' + x.voided + ' 张' : '');
  } else {
    $('#syncTip').textContent = '后台自动同步已开启：服务器每 5 分钟检查最近 7 天的组版工单';
  }
  PAPER_CATALOG = r.paperCatalog || [];
  const total = rows.reduce((s, x) => s + Math.round(x.qty), 0);
  const low = rows.filter(x => Math.round(x.qty) <= 0).length;
  $('#sumInfo').textContent = '共 ' + rows.length + ' 种纸' + (low ? '，' + low + ' 种缺货' : '');
  const tb = $('#tblStock tbody');
  tb.innerHTML = rows.map(row => {
    const q = Math.round(row.qty);
    const st = q < 0 ? '<span style="color:#d92d20;font-weight:700">缺 ' + (-q) + ' 张</span>'
      : q === 0 ? '<span class="dim">空</span>'
      : '<span style="color:#067647">有货</span>';
    return '<tr data-key="' + esc(row.key) + '">' +
      '<td>' + esc(matName(row.base) + ' ' + row.len + '×' + row.wid + ' ' + row.gsm + 'g') + '</td>' +
      '<td>' + esc(matName(row.base)) + '</td><td>' + row.gsm + 'g</td><td>' + row.len + '×' + row.wid + '</td>' +
      '<td><input type="number" step="1" value="' + q + '" data-set="' + esc(row.key) + '" style="width:100px" title="直接改成实际数量"></td>' +
      '<td>' + st + '</td><td></td></tr>';
  }).join('') || '<tr><td colspan="7" class="dim">还没有库存记录。点「入库」登记现有库存；ERP 组版工单会在后台自动同步。</td></tr>';
  refreshManualChoices();
}

$('#tblStock').addEventListener('change', async e => {
  const inp = e.target.closest('input[data-set]');
  if (!inp) return;
  const row = rows.filter(x => x.key === inp.dataset.set)[0];
  if (!row) return;
  const r = await api('POST', '/set', { base: row.base, gsm: row.gsm, len: row.len, wid: row.wid, qty: inp.value });
  if (!r.ok) { toast(r.error || '没改成'); return; }
  toast(matName(row.base) + ' ' + row.len + '×' + row.wid + ' ' + row.gsm + 'g → ' + Math.round(r.row.qty) + ' 张');
  load();
});

$('#btnReorder').addEventListener('click', async () => {
  const r = await api('GET', '/reorder-text');
  if (!r.ok) { toast(r.error || '生成失败'); return; }
  copyText(r.text, r.count ? '补货清单已复制（' + r.count + ' 种纸缺货）' : r.text);
});

$('#btnMov').addEventListener('click', async () => {
  const card = $('#movCard');
  if (card.style.display !== 'none') { card.style.display = 'none'; return; }
  const r = await api('GET', '/movements?limit=100');
  if (!r.ok) { toast(r.error || '取不到流水'); return; }
  const kinds = { layout: '组版下达扣纸', order: '下单扣纸', sync: '同步补扣', adjust: '手工调整', in: '入库' };
  $('#tblMov tbody').innerHTML = (r.list || []).map(m => {
    const row = rows.filter(x => x.key === m.key)[0];
    const nm = row ? matName(row.base) + ' ' + row.len + '×' + row.wid + ' ' + row.gsm + 'g' : (m.note || m.key);
    return '<tr><td>' + fmtDt(m.ts) + '</td><td>' + esc(nm) + '</td><td style="color:' +
      (m.delta < 0 ? '#d92d20' : '#067647') + '">' + (m.delta > 0 ? '+' : '') + m.delta + '</td><td>' + (kinds[m.kind] || esc(m.kind)) +
      '</td><td class="dim">' + esc(m.ref || '') + '</td></tr>';
  }).join('') || '<tr><td colspan="5" class="dim">还没有流水</td></tr>';
  card.style.display = '';
});

/* 用量看板：按近7/30个自然日的真实扣纸流水汇总，辅助采购备纸。 */
const usageNum = n => Math.round(Number(n) || 0).toLocaleString('zh-CN');
const usageAvgNum = n => (Number(n) || 0).toLocaleString('zh-CN', { maximumFractionDigits: 1 });
let usageDays = 7;
let usageRequestSeq = 0;
async function loadUsage(days) {
  usageDays = days;
  const requestSeq = ++usageRequestSeq;
  $$('#usageModal [data-usage-days]').forEach(b => b.classList.toggle('on', Number(b.dataset.usageDays) === days));
  $('#usageRange').textContent = '正在读取近 ' + days + ' 天用量…';
  $('#usageTotal').textContent = '—';
  $('#usageAvg').textContent = '—';
  $('#usageKinds').textContent = '—';
  $('#usageChart').innerHTML = '<div class="dim">正在读取用量…</div>';
  $('#tblUsage tbody').innerHTML = '';
  let r;
  try { r = await api('GET', '/usage?days=' + days); }
  catch (e) { r = { ok: false, error: e.message || '网络连接失败' }; }
  if (requestSeq !== usageRequestSeq) return;
  if (!r.ok) {
    $('#usageRange').textContent = '用量数据读取失败：' + (r.error || '未知错误');
    $('#usageChart').innerHTML = '<div class="dim">暂时无法读取用量，请稍后重试。</div>';
    return;
  }
  $('#usageRange').textContent = r.from + ' 至 ' + r.to + ' · 按组版扣纸流水统计';
  $('#usageTotal').textContent = usageNum(r.totalSheets) + ' 张';
  $('#usageAvg').textContent = usageAvgNum(r.avgDaily) + ' 张/天';
  const used = (r.papers || []).filter(p => p.sheets > 0);
  $('#usageKinds').textContent = used.length + ' 种';
  const daily = r.daily || [];
  const max = Math.max(1, ...daily.map(d => Number(d.sheets) || 0));
  $('#usageChart').innerHTML = daily.map(d => {
    const value = Number(d.sheets) || 0;
    const height = value ? Math.max(2, Math.round(value / max * 135)) : 0;
    const label = String(d.date || '').slice(5);
    return '<div class="usage-day" title="' + esc(d.date) + '：' + usageNum(value) + ' 张">' +
      '<span class="usage-day-value">' + (value ? usageNum(value) : '') + '</span>' +
      '<div class="usage-day-bar-wrap"><div class="usage-day-bar" style="height:' + height + 'px"></div></div>' +
      '<span class="usage-day-label">' + esc(label) + '</span></div>';
  }).join('') || '<div class="dim">暂无用量数据</div>';
  $('#tblUsage tbody').innerHTML = (r.papers || []).map(p => {
    const cover = p.coverDays == null ? '暂无近期用量' : (p.stock <= 0 ? '<span class="usage-low">库存不足</span>' : usageAvgNum(p.coverDays) + ' 天');
    const restock = p.avgDaily > 0 ? usageNum(Math.ceil(Math.max(0, p.avgDaily * 7 - p.stock) / 1000) * 1000) + ' 张' : '暂无用量';
    return '<tr><td>' + esc(p.name || matName(p.base) + ' ' + p.len + '×' + p.wid + ' ' + p.gsm + 'g') + '</td>' +
      '<td>' + usageNum(p.sheets) + '</td><td>' + usageAvgNum(p.avgDaily) + '</td>' +
      '<td>' + usageNum(p.stock) + '</td><td>' + cover + '</td><td>' + restock + '</td></tr>';
  }).join('') || '<tr><td colspan="6" class="dim">当前没有库存记录</td></tr>';
}
$('#btnUsage').addEventListener('click', () => {
  $('#usageModal').classList.add('on');
  loadUsage(usageDays);
});
$$('#usageModal [data-usage-days]').forEach(b => b.addEventListener('click', () => loadUsage(Number(b.dataset.usageDays))));
$('#usageClose').addEventListener('click', () => $('#usageModal').classList.remove('on'));
$('#usageModal').addEventListener('mousedown', e => { if (e.target.id === 'usageModal') $('#usageModal').classList.remove('on'); });

/* 入库 */
/* 材质代码 ↔ 中文名双向解析（表单里填中文名也认） */
function resolveBase(input) {
  const v = String(input || '').trim();
  if (!v) return '';
  if (SRV_MATS.filter(x => x.base === v)[0]) return v;
  const byName = SRV_MATS.filter(x => x.name === v)[0];
  if (byName) return byName.base;
  const byLocal = Object.keys(MAT_NAMES).filter(b => MAT_NAMES[b] === v || b === v)[0];
  return byLocal || v;                                 // 认不出就当自定义代码
}
function manualPaperRows() {
  const byKey = {};
  PAPER_CATALOG.concat(rows).forEach(x => {
    if (!x || !x.base || !(Number(x.len) > 0) || !(Number(x.wid) > 0) || !(Number(x.gsm) > 0)) return;
    const key = [x.base, Math.round(Number(x.len)), Math.round(Number(x.wid)), Math.round(Number(x.gsm))].join('|');
    byKey[key] = { base: x.base, len: Math.round(Number(x.len)), wid: Math.round(Number(x.wid)), gsm: Math.round(Number(x.gsm)) };
  });
  return Object.keys(byKey).map(k => byKey[k]);
}
function setDatalistOptions(list, values, labelOf) {
  list.innerHTML = values.map(x => '<option value="' + esc(x.value) + '">' + esc(labelOf(x)) + '</option>').join('');
}
function refreshManualChoices() {
  const base = $('#inBase'), size = $('#inSize'), gsm = $('#inGsm');
  const selectedBase = base.value, selectedSize = size.value;
  const papers = manualPaperRows();
  const known = {};
  SRV_MATS.forEach(x => { if (x && x.base) known[x.base] = x.name || x.base; });
  Object.keys(MAT_NAMES).forEach(x => { if (!known[x]) known[x] = MAT_NAMES[x]; });
  papers.forEach(x => { if (!known[x.base]) known[x.base] = x.base; });
  const bases = Object.keys(known).filter(b => papers.some(x => x.base === b)).sort((a, b) => known[a].localeCompare(known[b], 'zh-CN'));
  // datalist 选中后会把 option.value 写回输入框；用中文名作 value，resolveBase 再转回内部代码。
  // 这样下拉候选和选中后的输入框都只显示「单淋膜」，不会露出 danlinmo。
  const baseChoices = [];
  const seenBaseNames = {};
  bases.forEach(baseCode => {
    const name = known[baseCode] || baseCode;
    if (seenBaseNames[name]) return;
    seenBaseNames[name] = true;
    baseChoices.push({ value: name });
  });
  setDatalistOptions($('#baseList'), baseChoices, () => '');
  $('#manualTip').textContent = bases.length
    ? '手动入库：材质、尺寸、克重可从下拉建议选择，也可以直接输入新值；尺寸格式如 850×530。'
    : '手动入库：可直接输入材质、尺寸和克重，尺寸格式如 850×530。';
  if (resolveBase(selectedBase)) {
    refreshManualSizes();
    const hasSize = Array.from($('#sizeList').options).some(x => x.value === selectedSize && x.value);
    if (hasSize) {
      size.value = selectedSize;
      refreshManualGsms();
      return;
    }
  } else {
    setDatalistOptions($('#sizeList'), [], x => x.label);
  }
  setDatalistOptions($('#gsmList'), [], x => x.label);
}
function refreshManualSizes() {
  const base = resolveBase($('#inBase').value);
  const sizes = {};
  manualPaperRows().filter(x => x.base === base).forEach(x => { sizes[x.len + '|' + x.wid] = { value: x.len + '|' + x.wid, len: x.len, wid: x.wid }; });
  const values = Object.keys(sizes).map(k => sizes[k]).sort((a, b) => b.len - a.len || b.wid - a.wid);
  setDatalistOptions($('#sizeList'), values.map(x => ({ value: x.len + '×' + x.wid })), x => x.value);
  setDatalistOptions($('#gsmList'), [], x => x.value);
}
function refreshManualGsms() {
  const base = resolveBase($('#inBase').value), size = parseManualSize($('#inSize').value);
  const gsms = {};
  if (size) manualPaperRows().filter(x => x.base === base && x.len === size[0] && x.wid === size[1])
    .forEach(x => { gsms[x.gsm] = true; });
  setDatalistOptions($('#gsmList'), Object.keys(gsms).map(value => ({ value: value })), x => x.value + ' g');
}
function parseManualSize(value) {
  const parts = String(value || '').trim().split(/[×xX*]/).map(s => Math.round(Number(s.trim())) || 0);
  return parts.length === 2 && parts[0] > 0 && parts[1] > 0 ? parts : null;
}
$('#inBase').addEventListener('input', refreshManualSizes);
$('#inSize').addEventListener('input', refreshManualGsms);
function openAdd() {
  $('#addModal').classList.add('on');
  /* 缺纸的行 → 整张补货清单（张数按 1000 整数预填）；没有缺纸行则显示手动填一行 */
  const low = rows.filter(x => Math.round(x.qty) < 0);
  const listBox = $('#reorderList'), tb = $('#tblPick tbody');
  const empty = $('#reorderEmpty'), form = $('#reorderForm'), ok = $('#inOk');
  if (!low.length) {
    listBox.style.display = 'none';
    empty.style.display = '';
    form.style.display = 'none';
    ok.disabled = true;
    tb.innerHTML = '';
    return;
  }
  empty.style.display = 'none';
  form.style.display = '';
  ok.disabled = false;
  listBox.style.display = '';
  tb.innerHTML = low.map(row => {
    const lack = -Math.round(row.qty);
    /* 张数向上取整到 1000 的整数倍（纸厂按件/令整批送货） */
    const buy = Math.ceil(lack / 1000) * 1000;
    return '<tr data-key="' + esc(row.key) + '">' +
      '<td>' + esc(matName(row.base)) + '</td><td>' + row.gsm + 'g</td><td>' + row.len + '×' + row.wid + '</td>' +
      '<td class="dim">' + Math.round(row.qty) + '</td>' +
      '<td><input type="number" step="1000" min="0" value="' + buy + '" data-in="' + esc(row.key) + '" style="width:110px"></td></tr>';
  }).join('');
}
$('#btnAdd').addEventListener('click', openAdd);
$('#inCancel').addEventListener('click', () => $('#addModal').classList.remove('on'));
$('#addModal').addEventListener('mousedown', e => { if (e.target.id === 'addModal') $('#addModal').classList.remove('on'); });

/* 补货入库：只处理缺货清单里的纸张 */
$('#inOk').addEventListener('click', async () => {
  const ref = $('#inRefReorder').value.trim();
  const items = [];
  $$('#tblPick input[data-in]').forEach(inp => {
    const n = Math.round(Number(inp.value)) || 0;
    if (!(n > 0)) return;
    const row = rows.filter(x => x.key === inp.dataset.in)[0];
    if (row) items.push({ base: row.base, gsm: row.gsm, len: row.len, wid: row.wid, sheets: n });
  });
  if (!items.length) { toast('张数都填的 0，没有要入库的'); return; }
  $('#inOk').disabled = true;
  let doneN = 0, failed = [];
  try {
    for (const it of items) {
      let r;
      try {
        r = await api('POST', '/add', { base: it.base, gsm: it.gsm, len: it.len, wid: it.wid, sheets: it.sheets,
          ref: ref || '按补货清单入库' });
      } catch (e) { r = { ok: false, error: e.message || '网络连接失败' }; }
      if (!r.ok) { failed.push(matName(it.base) + '：' + (r.error || '入库失败')); continue; }
      doneN++;
    }
  } finally { $('#inOk').disabled = false; }
  if (doneN) {
    toast('入库完成 ' + doneN + ' 项' + (failed.length ? '，失败 ' + failed.length + ' 项' : ''));
    $('#addModal').classList.remove('on');
    $('#inRefReorder').value = '';
    load();
  } else if (failed.length) toast(failed.join('；'));
});

/* 手动入库：独立弹窗，单独登记一笔 */
function openManual() {
  $('#manualModal').classList.add('on');
  refreshManualChoices();
  $('#inBase').focus();
}
$('#btnManual').addEventListener('click', openManual);
$('#inCancelManual').addEventListener('click', () => $('#manualModal').classList.remove('on'));
$('#manualModal').addEventListener('mousedown', e => { if (e.target.id === 'manualModal') $('#manualModal').classList.remove('on'); });
$('#inOkManual').addEventListener('click', async () => {
  const ref = $('#inRef').value.trim();
  const base = resolveBase($('#inBase').value);
  const size = parseManualSize($('#inSize').value);
  const gsm = Math.round(Number($('#inGsm').value)) || 0;
  const sheets = Math.round(Number($('#inSheets').value)) || 0;
  if (!base || !size || !(gsm > 0) || !(sheets > 0)) {
    toast('请选择材质、开料尺寸、克重，并填写大于 0 的张数'); return;
  }
  $('#inOkManual').disabled = true;
  let r;
  try {
    r = await api('POST', '/add', {
      base: base, gsm: gsm, len: Math.max(size[0], size[1]), wid: Math.min(size[0], size[1]),
      sheets: sheets, ref: ref || '手动入库'
    });
  } catch (e) { r = { ok: false, error: e.message || '网络连接失败' }; }
  finally { $('#inOkManual').disabled = false; }
  if (!r.ok) { toast(r.error || '入库失败'); return; }
  toast('手动入库完成：' + matName(base) + ' ' + Math.max(size[0], size[1]) + '×' + Math.min(size[0], size[1]) + ' ' + gsm + 'g +' + sheets + ' 张');
  $('#manualModal').classList.remove('on');
  $('#inBase').value = ''; $('#inSize').value = ''; $('#inGsm').value = ''; $('#inSheets').value = ''; $('#inRef').value = '';
  refreshManualChoices();
  load();
});

load();
setInterval(load, 10 * 60 * 1000);
