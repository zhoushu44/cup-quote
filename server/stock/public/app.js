/* ============================================================
 * 纸库存 · 独立页面（/stock/）
 * 数据走 /api/stock/*；无登录（与报价系统同：内网使用）
 * ============================================================ */
'use strict';
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let rows = [];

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
  }).join('') || '<tr><td colspan="7" class="dim">还没有库存记录。点「同步 ERP 组版工单」扣掉已下达工单的用纸，或点「入库」登记现有库存。</td></tr>';
  $('#baseList').innerHTML = rows.map(x => '<option value="' + esc(x.base) + '">').join('');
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

/* 同步：弹窗选日期（从所选日期到今天），按单号去重不会重复扣 */
function dstr(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
$('#btnSync').addEventListener('click', () => {
  const inp = $('#syncFrom');
  if (!inp.value) inp.value = dstr(new Date(Date.now() - 7 * 86400000));   // 默认最近 7 天
  $('#syncModalTip').textContent = '';
  $('#syncModal').classList.add('on');
});
$$('#syncModal [data-days]').forEach(b => b.addEventListener('click', () => {
  $('#syncFrom').value = dstr(new Date(Date.now() - Number(b.dataset.days) * 86400000));
}));
$('#syncCancel').addEventListener('click', () => $('#syncModal').classList.remove('on'));
$('#syncModal').addEventListener('mousedown', e => { if (e.target.id === 'syncModal') $('#syncModal').classList.remove('on'); });
$('#syncGo').addEventListener('click', async () => {
  const from = $('#syncFrom').value;
  if (!from) { $('#syncModalTip').textContent = '先选开始日期'; return; }
  const days = Math.max(1, Math.ceil((Date.now() - new Date(from + 'T00:00:00').getTime()) / 86400000));
  $('#syncModalTip').textContent = '正在同步 ' + from + ' 到今天组版下达的工单…';
  $('#syncGo').disabled = true;
  const r = await api('POST', '/sync-erp', { days: days });
  $('#syncGo').disabled = false;
  if (!r.ok) { $('#syncModalTip').textContent = '同步失败：' + (r.error || ''); return; }
  const msg = '同步完成：组版工单 ' + r.total + ' 张，新扣纸 ' + r.deducted + ' 张，已扣过跳过 ' + r.skipped + ' 张' + (r.voided ? '，作废 ' + r.voided + ' 张' : '') +
    (r.unmatched && r.unmatched.length ? '，识别不出 ' + r.unmatched.length + ' 张' : '');
  $('#syncModalTip').textContent = msg;
  $('#syncTip').textContent = dstr(new Date()) + ' 同步（自 ' + from + '）：新扣 ' + r.deducted + ' 张工单，跳过已扣 ' + r.skipped + ' 张';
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
function openAdd() {
  $('#addModal').classList.add('on');
  /* 缺纸的行 → 整张补货清单（张数按 1000 整数预填）；没有缺纸行则显示手动填一行 */
  const low = rows.filter(x => Math.round(x.qty) < 0);
  const listBox = $('#reorderList'), tb = $('#tblPick tbody');
  const manualTip = $('#manualTip'), manualForm = $('#manualForm');
  if (!low.length) {
    listBox.style.display = 'none';
    manualTip.style.display = ''; manualForm.style.display = '';
    return;
  }
  manualTip.style.display = 'none'; manualForm.style.display = 'none';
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

/* 确认入库：清单模式 → 逐行入库（跳过 0/空行）；手动模式 → 单行 */
$('#inOk').addEventListener('click', async () => {
  const listMode = $('#reorderList').style.display !== 'none';
  const ref = $('#inRef').value.trim() || (listMode ? '按补货清单入库' : '');
  if (listMode) {
    const inputs = $$('#tblPick input[data-in]');
    const items = [];
    inputs.forEach(inp => {
      const n = Math.round(Number(inp.value)) || 0;
      if (!(n > 0)) return;
      const row = rows.filter(x => x.key === inp.dataset.in)[0];
      if (row) items.push({ base: row.base, gsm: row.gsm, len: row.len, wid: row.wid, sheets: n });
    });
    if (!items.length) { toast('张数都填的 0，没有要入库的'); return; }
    let doneN = 0, lastRow = null;
    for (const it of items) {
      const r = await api('POST', '/add', { base: it.base, gsm: it.gsm, len: it.len, wid: it.wid, sheets: it.sheets, ref: ref });
      if (!r.ok) { toast(matName(it.base) + ' 入库失败：' + (r.error || '')); continue; }
      doneN++; lastRow = r.row;
    }
    if (doneN) {
      toast('已按清单入库 ' + doneN + ' 种纸' + (lastRow ? '，最后一种现有 ' + Math.round(lastRow.qty) + ' 张' : ''));
      $('#addModal').classList.remove('on');
      $('#inRef').value = '';
      load();
    }
    return;
  }
  /* 手动单行 */
  const base = resolveBase($('#inBase').value);
  const gsm = Math.round(Number($('#inGsm').value)) || 0;
  const size = ($('#inSize').value || '').split(/[×x*]/).map(s => Math.round(Number(s.trim())) || 0);
  const sheets = Math.round(Number($('#inSheets').value)) || 0;
  if (!(gsm > 0) || size.length !== 2 || !(size[0] > 0) || !(size[1] > 0) || !(sheets > 0)) { toast('克重 / 开料 / 张数都要填对'); return; }
  const r = await api('POST', '/add', { base: base, gsm: gsm, len: size[0], wid: size[1], sheets: sheets, ref: $('#inRef').value.trim() });
  if (!r.ok) { toast(r.error || '入库失败'); return; }
  toast('已入库 ' + sheets + ' 张 → 现有 ' + Math.round(r.row.qty) + ' 张');
  $('#addModal').classList.remove('on');
  $('#inGsm').value = ''; $('#inSize').value = ''; $('#inSheets').value = ''; $('#inRef').value = '';
  load();
});

load();
