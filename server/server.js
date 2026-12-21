/* ============================================================
 * 纸杯报价系统 · 服务端（不依赖任何第三方包）
 *   1) 提供网页（index.html + assets/）
 *   2) 提供已保存报价单的存取接口（/api/*），数据落在 DATA 目录：
 *        DATA/q/<id>.json   每张报价单一个文件（含版面图）
 *   用环境变量 PORT / DATA 配置，默认 3000 / /data
 * ============================================================ */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const erp = require('./erp');

const PORT = parseInt(process.env.PORT || '3000', 10);
const DATA = process.env.DATA || '/data';
/* 网页目录：镜像里是 public/；直接在仓库里跑（没有 public/）就用仓库根目录 */
const ROOT = process.env.ROOT || (fs.existsSync(path.join(__dirname, '..', 'public', 'index.html'))
  ? path.join(__dirname, '..', 'public') : path.join(__dirname, '..'));
const QDIR = path.join(DATA, 'q');
const MAX_BODY = 20 * 1024 * 1024;      // 版面图压缩后约 0.2~1MB，留足余量
const LIST_MAX = 30;
const syncModule = require('./sync');

/* ---------- 客户跟进模块：页面在 /crm/，接口在 /api/crm/*，数据在 DATA/crm/ ----------
 * ERP 账号用同一个 DATA/erp.json，和报价系统共用一份。模块起不来也不影响报价。 */
const CRM_WEB = '/crm';
const CRM_API = '/api/crm/';
const SYNC_WEB = '/sync';
const SYNC_API = '/api/sync/';
const crm = require('./crm');
let crmApi = null;
let crmSync = null;
try {
  const c = crm.mount({ data: path.join(DATA, 'crm'), erpData: DATA,
    onErpConfig: config => erp.writeCfg(DATA, { url: config.url, user: config.user, pass: config.pass }) });
  crmApi = c.handleApi;
  crmSync = c;
  console.log('客户跟进：客户 ' + c.customers + ' 个，订单 ' + c.orders + ' 条');
} catch (e) {
  console.error('客户跟进模块没有启动（报价功能不受影响）：', e.message);
}

/* ---------- 纸库存模块：接口 /api/stock/*，数据在 DATA/stock/ ----------
 * 开料纸按张记；下单ERP成功后自动扣纸；同步 ERP 最近 7 天订单补扣（按单号去重）。 */
const STOCK_API = '/api/stock/';
const STOCK_WEB = '/stock';
const SALES_WEB = '/sales';
const SCHEDULE_WEB = '/schedule';
const stockMod = require('./stock');
const scheduleMod = require('./schedule');
function num(v) { const n = parseFloat(v); return isFinite(n) ? n : 0; }
let stockApi = null;
let stockSync = null;
try {
  const specs = require(path.join(ROOT, 'assets', 'data.js')) && null;
} catch (e) { /* data.js 是浏览器脚本，不能 require，杯型表从下面 SPECS 来 */ }
/* 杯型尺寸表：从 index.html 引的 data.js 里抽不出来（浏览器脚本），这里内置常用字段，
   同步估算时只用「盎司 + 上口/下口/高」，与 assets/data.js 的 specs 保持同步（脚本校验会比对） */
const STOCK_SPECS = loadSpecsForStock();
function loadPaperCatalogForStock() {
  try {
    const src = fs.readFileSync(path.join(ROOT, 'assets', 'data.js'), 'utf8');
    const window = {};
    new Function('window', src)(window);
    return ((window.PC_DATA || {}).paperStock || []).map(p => ({
      base: p.base || 'cupstock', len: num(p.len), wid: num(p.wid), gsm: num(p.gsm)
    })).filter(p => p.base && p.len > 0 && p.wid > 0 && p.gsm > 0);
  } catch (e) {
    console.error('纸库存：纸张目录读不到（手动入库选项受限）：', e.message);
    return [];
  }
}
const STOCK_PAPER_CATALOG = loadPaperCatalogForStock();
function loadSpecsForStock() {
  try {
    const src = fs.readFileSync(path.join(ROOT, 'assets', 'data.js'), 'utf8');
    /* data.js 是 (function(){ window.PC_DATA = {...} })() 形态的浏览器脚本：
       用 Function 构造器在沙箱里执行，取出 PC_DATA.specs */
    const window = {};
    new Function('window', src)(window);
    return ((window.PC_DATA || {}).specs || []).map(s => ({
      id: s.id, oz: s.oz, top: s.top, bottom: s.bottom, height: s.height, defW: s.defW, name: s.name
    }));
  } catch (e) {
    console.error('纸库存：杯型表读不到（同步估算功能受限）：', e.message);
    return [];
  }
}
try {
  const s = stockMod.mount({
    data: DATA,
    specs: STOCK_SPECS,
    paperCatalog: STOCK_PAPER_CATALOG,
    matName: function (base) { return base; },
    startN: 8,
    /* 纸库存按「组版下达」工单扣：拉 ERP 生产单办公台最近 N 天的工单
     * 接口 GET /work/workmanager/statuslist（页面 /worder/workmanager 用的就是这个） */
    erpWorkorders: async function (days) {
      const since = new Date(Date.now() - days * 86400000);
      const d = since.getFullYear() + '-' + String(since.getMonth() + 1).padStart(2, '0') + '-' + String(since.getDate()).padStart(2, '0');
      const list = [];
      for (let page = 1; page <= 40; page++) {
        const j = await erp.api(DATA, '/work/workmanager/statuslist?pageNum=' + page + '&pageSize=100&status=all&onlyself=false&order=desc');
        const rows = j.rows || [];
        rows.forEach(x => { if (String(x.createTime || '') >= d) list.push(x); });
        const oldest = rows.length ? String(rows[rows.length - 1].createTime || '') : '';
        if (rows.length < 100 || oldest < d) break;
      }
      return { list: list };
    },
    erpSync: {
      /* ERP 最近 N 天的销售订单（走 erp.js 的会话；erp.js 没配账号时抛错由接口转成 502） */
      recentOrders: async function (days) {
        const since = new Date(Date.now() - days * 86400000);
        const d = since.getFullYear() + '-' + String(since.getMonth() + 1).padStart(2, '0') + '-' + String(since.getDate()).padStart(2, '0');
        const list = [];
        /* ERP 不认 createTime 排序，按 id 倒序（新单在前）翻页，翻过 7 天就停 */
        for (let page = 1; page <= 40; page++) {
          const j = await erp.api(DATA, '/order/saleorder/list?pageNum=' + page + '&pageSize=100&orderByColumn=id&isAsc=desc');
          const rows = j.rows || [];
          rows.forEach(x => { if (String(x.createTime || '') >= d) list.push(x); });
          const oldest = rows.length ? String(rows[rows.length - 1].createTime || '') : '';
          if (rows.length < 100 || oldest < d) break;
        }
        return { list: list };
      }
    },
    findQuote: function (no) {
      /* 按报价单号找存档（含成本快照） */
      try {
        for (const f of fs.readdirSync(QDIR)) {
          if (!f.endsWith('.json')) continue;
          const rec = JSON.parse(fs.readFileSync(path.join(QDIR, f), 'utf8'));
          if (rec.no === no) return { no: rec.no, cost: (rec.data || {}).cost || null, inputs: (rec.data || {}).inputs || {} };
        }
      } catch (e) { /* 目录读不了就当没有 */ }
      return null;
    },
    defaultPaperFor: function (specId, hollow, gsm) {
      /* 找不到报价单时的估算纸：先查开料表 specSheets，没有就按 杯型分组 → 材质族 → 同克重 找（与前端 defaultPaperId 同规则） */
      try {
        const src = fs.readFileSync(path.join(ROOT, 'assets', 'data.js'), 'utf8');
        const window = {};
        new Function('window', src)(window);
        const D = window.PC_DATA || {};
        const ids = (D.specSheets || {})[specId] || [];
        let sheets = ids.map(x => typeof x === 'string' ? { id: x } : x).filter(x => x.id);
        if (!sheets.length) {
          /* 开料表没配：按分组定材质族，取该族该克重第一张纸 */
          const sp = (D.specs || []).filter(s => s.id === specId)[0] || {};
          const g = String(sp.group || '');
          let base = 'cupstock';
          if (g.indexOf('金箔') >= 0) base = 'gold';
          else if (g.indexOf('银箔') >= 0) base = 'silver';
          else if (g.indexOf('瓦楞') >= 0) base = 'corr';
          const want = num(gsm) || num(sp.defW) || 268;
          const pick = b => (D.paperStock || []).filter(p => (p.base || 'cupstock') === b && num(p.gsm) === want)[0] ||
            (D.paperStock || []).filter(p => (p.base || 'cupstock') === b)[0];
          const hit = pick(base) || pick('cupstock');
          if (hit) sheets = [{ id: hit.id }];
        }
        return sheets.map((x, i) => {
          const p = (D.paperStock || []).filter(pp => pp.id === x.id)[0] || {};
          return { base: p.base || 'cupstock', gsm: p.gsm || gsm, len: p.len || 850, wid: p.wid || 530, pack: num(x.pack) || 0 };
        });
      } catch (e) { return []; }
    },
    autoPackFor: function (sp, paper) {
      /* 与前端 autoPack 同公式（specId 对应的杯型尺寸 + 纸张长宽） */
      const L = paper.len || 787, W = paper.wid || 1092;
      const tw = Math.PI * sp.top, bw = Math.PI * sp.bottom;
      if (!(tw > 0) || !(bw > 0)) return 0;
      const avg = (tw + bw) / 2;
      const rowH = Math.hypot(sp.height, (sp.top - sp.bottom) / 2) + 14;
      function one(A, B) {
        const cols = A >= tw ? 1 + Math.floor((A - tw) / avg) : 0;
        return cols * Math.floor(B / rowH);
      }
      return Math.max(one(L, W), one(W, L));
    }
  });
  stockApi = s.handleApi;
  stockSync = s;
  console.log('纸库存：已启动（数据在 ' + path.join(DATA, 'stock') + '）');
} catch (e) {
  console.error('纸库存模块没有启动（报价功能不受影响）：', e.message);
}
const scheduleBoard = scheduleMod.mount({ data: DATA, erp: erp });

fs.mkdirSync(QDIR, { recursive: true });

/* ---------- 存储 ---------- */
const index = [];                       // 内存里的摘要列表（倒序：新的在前）

function indexAdd(rec) {
  const i = index.findIndex(function (r) { return r.id === rec.id; });
  const row = {
    id: rec.id, no: rec.no, ts: rec.ts, cust: rec.cust, contact: rec.contact,
    mode: rec.mode, spec: rec.spec, qty: rec.qty, total: rec.total
  };
  if (i >= 0) index[i] = row; else index.push(row);
  index.sort(function (a, b) { return b.ts - a.ts; });
  return row;
}

function rebuildIndex() {
  index.length = 0;
  let n = 0;
  for (const f of fs.readdirSync(QDIR)) {
    if (!f.endsWith('.json')) continue;
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(QDIR, f), 'utf8'));
      if (rec && rec.id) { indexAdd(rec); n++; }
    } catch (e) { console.error('读不了的记录文件：' + f, e.message); }
  }
  return n;
}

function recPath(id) {
  if (!/^[a-z0-9]{6,40}$/i.test(id)) return null;
  return path.join(QDIR, id + '.json');
}

/* 先写临时文件再改名：写到一半断电也不会留下坏文件 */
function writeJson(file, obj) {
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, file);
}

/* 单号：PC + 日期 + 三位流水。已有的最大流水 + 1，没有就从 100 开始 */
function nextSeq(date) {
  const pre = 'PC' + date + '-';
  let max = 99;
  for (const r of index) {
    if (r.no && r.no.indexOf(pre) === 0) {
      const n = parseInt(r.no.slice(pre.length), 10);
      if (n > max) max = n;
    }
  }
  return max + 1;
}

function norm(s) {
  return String(s == null ? '' : s).toLowerCase().replace(/[^0-9a-z\u4e00-\u9fa5]/g, '');
}

/* 搜索：单号（去掉横线等符号后包含即可）或 客户名称 / 联系人（包含即可） */
function search(q) {
  const k = norm(q);
  if (!k) return index.slice(0, 8);                       // 没输入 → 最近保存的 8 张
  const out = [];
  for (const r of index) {
    if (norm(r.no).indexOf(k) >= 0 || norm(r.cust).indexOf(k) >= 0 || norm(r.contact).indexOf(k) >= 0) out.push(r);
    if (out.length >= LIST_MAX) break;
  }
  return out;
}

/* ---------- 业务员业绩（按下单ERP成功的报价单统计） ----------
 * month = 'YYYY-MM'：只统计这个月下的单；空 = 全部。
 * 老报价单的 erp 里没有 saleMan 时，用报价单里记的业务员字段（inputs.quote.saleMan），仍为空就归老板娘。 */
const UNASSIGNED = '（未填业务员）';
const OWNER_SALEMAN = '吴巧红';
function salesManOrOwner(value) {
  const name = String(value || '').trim();
  return !name || name === UNASSIGNED ? OWNER_SALEMAN : name;
}
function salesReport(month) {
  const byMan = {};                // 业务员 → {orders, qty, money, products:{}}
  const details = [];
  for (const f of fs.readdirSync(QDIR)) {
    if (!f.endsWith('.json')) continue;
    let rec;
    try { rec = JSON.parse(fs.readFileSync(path.join(QDIR, f), 'utf8')); } catch (e) { continue; }
    const erp = rec.data && rec.data.erp;
    if (!erp || !erp.code) continue;                              // 没下过 ERP 的不算
    const ts = Number(erp.ts) || rec.ts || 0;
    const d = new Date(ts);
    const ym = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    if (month && ym !== month) continue;
    const rawMan = String(erp.saleMan || (rec.data.inputs && rec.data.inputs.quote && rec.data.inputs.quote.saleMan) || '').trim();
    const man = salesManOrOwner(rawMan);
    const qty = Number(erp.qty) || Number(rec.qty) || 0;
    const money = Number(erp.money) || Number(rec.total) || 0;
    const product = String(erp.product || rec.spec || '');
    const row = byMan[man] || (byMan[man] = { saleMan: man, orders: 0, qty: 0, money: 0, attrOrders: 0, attrMoney: 0, products: {} });
    row.orders++; row.qty += qty; row.money += money;
    if (!rawMan || rawMan === UNASSIGNED) { row.attrOrders++; row.attrMoney += money; }
    row.products[product] = (row.products[product] || 0) + qty;
    details.push({ ts: ts, date: ymdDash(d), saleMan: man, attr: rawMan && rawMan !== UNASSIGNED ? '' : 'owner', no: rec.no, erpCode: erp.code, name: erp.name || '', product: product, qty: qty, money: money, customer: rec.cust || '' });
  }
  const list = Object.values(byMan).sort((a, b) => b.money - a.money);
  details.sort((a, b) => b.ts - a.ts);
  const total = { orders: 0, qty: 0, money: 0, attrOrders: 0, attrMoney: 0 };
  list.forEach(r => { total.orders += r.orders; total.qty += r.qty; total.money += r.money; total.attrOrders += r.attrOrders; total.attrMoney += r.attrMoney; });
  /* 有数据的月份清单（给页面下拉用） */
  const months = {};
  for (const f of fs.readdirSync(QDIR)) {
    if (!f.endsWith('.json')) continue;
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(QDIR, f), 'utf8'));
      const erp = rec.data && rec.data.erp;
      if (!erp || !erp.code) continue;
      const d = new Date(Number(erp.ts) || rec.ts || 0);
      const ym = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
      months[ym] = (months[ym] || 0) + 1;
    } catch (e) { /* 坏文件跳过 */ }
  }
  return { month: month, list: list, total: total, details: details.slice(0, 500), months: Object.keys(months).sort().reverse() };
}
function ymdDash(d) { d = d || new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function ymdMonth(d) { d = d || new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }

/* ---------- 业务员业绩 · 直接从 ERP 拉生产单（含业务员在 ERP 里手工开的单） ----------
 * 按月存缓存 DATA/sales/erp-YYYY-MM.json，每个缓存记 lastId（该月拉到的最大订单 id）。
 * 同步某月：有缓存 → 只拉 id > lastId 的新单（翻页从第 1 页起，遇到 id ≤ lastId 就停，几秒钟）；
 *           没缓存 → 拉整月（翻到这个月之前就停）。
 * ERP 列表接口不支持按月过滤，只能按 id 倒序翻页 + createTime 过滤。
 * 作废单（voidFlag=1）不算。业务员栏为空的单只在报表里归到老板娘吴巧红，不回写 ERP 原单。 */
const SALES_DIR = path.join(DATA, 'sales');
const salesCacheFile = month => path.join(SALES_DIR, 'erp-' + month + '.json');
function readSalesCache(month) {
  try { return JSON.parse(fs.readFileSync(salesCacheFile(month), 'utf8')); }
  catch (e) { return null; }
}
function writeSalesCache(rep) {
  try { fs.mkdirSync(SALES_DIR, { recursive: true }); writeJson(salesCacheFile(rep.month), rep); } catch (e) { /* 缓存写不了不影响 */ }
}
function salesErpMonths() {
  const out = [];
  try {
    for (const f of fs.readdirSync(SALES_DIR)) {
      const m = /^erp-(\d{4}-\d{2})\.json$/.exec(f);
      if (m) out.push(m[1]);
    }
  } catch (e) { /* 没缓存目录 */ }
  return out.sort().reverse();
}
/* ---------- 未填业务员统一归老板娘 ----------
 * ERP 原单和报价系统历史数据均不回写，只在报表展示时把空白业务员归到吴巧红。 */
function attributeSales(all) {
  all.forEach(r => {
    const raw = String(r.saleManRaw || r.saleMan || '').trim();
    r.saleMan = salesManOrOwner(raw);
    r.attr = raw && raw !== UNASSIGNED ? '' : 'owner';
  });
  return all;
}
/* 把明细列表汇总成报表 */
function summarizeSales(month, details, extra) {
  const byMan = {};
  details.forEach(d => {
    const rawMan = String(d.saleMan || '').trim();
    const saleMan = salesManOrOwner(rawMan);
    const attributed = !!d.attr || !rawMan || rawMan === UNASSIGNED;
    const r = byMan[saleMan] || (byMan[saleMan] = { saleMan: saleMan, orders: 0, qty: 0, money: 0, attrOrders: 0, attrMoney: 0, products: {} });
    r.orders++; r.qty += d.qty; r.money += d.money;
    if (attributed) { r.attrOrders++; r.attrMoney += d.money; }
    r.products[d.product] = (r.products[d.product] || 0) + d.qty;
  });
  const list = Object.values(byMan).sort((x, y) => y.money - x.money);
  const t = { orders: 0, qty: 0, money: 0, attrOrders: 0, attrMoney: 0 };
  list.forEach(r => { t.orders += r.orders; t.qty += r.qty; t.money += r.money; t.attrOrders += r.attrOrders; t.attrMoney += r.attrMoney; });
  const visibleDetails = details.map(d => {
    const rawMan = String(d.saleMan || '').trim();
    return !rawMan || rawMan === UNASSIGNED ? Object.assign({}, d, { saleMan: OWNER_SALEMAN, attr: 'owner' }) : d;
  }).sort((x, y) => y.ts - x.ts).slice(0, 3000);
  return Object.assign({ month: month, source: 'erp', list: list, total: t, details: visibleDetails }, extra || {});
}
const erpTs = x => new Date(String(x.createTime || '').replace(' ', 'T')).getTime();
const erpRow = x => ({
  id: Number(x.id) || 0, ts: erpTs(x), date: String(x.createTime || '').slice(0, 10), saleMan: String(x.salMan || '').trim() || '（未填业务员）',
  no: '', erpCode: x.code || '', name: x.name || '', product: String(x.product || ''),
  qty: Number(x.orderQty) || 0, money: Number(x.orderMoney) || 0, customer: x.customer || '', void: Number(x.voidFlag) === 1
});
/* 拉某个月的 ERP 单（增量：有缓存只拉新的），返回 { added, scanned, fresh } */
let salesSyncState = null;
let salesUnifiedPromise = null;
/* 同一个月的同步只允许有一个 Promise；手动同步和统一同步都走这里。 */
const salesMonthLocks = new Map();

function salesPrevMonth(month) {
  if (!/^\d{4}-\d{2}$/.test(month || '')) return '';
  const d = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 2, 1);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

function salesSyncMonths(force) {
  const out = [];
  const seen = {};
  const add = month => {
    if (/^\d{4}-\d{2}$/.test(month || '') && !seen[month]) { seen[month] = 1; out.push(month); }
  };
  const current = ymdMonth();
  add(current);
  add(salesPrevMonth(current));
  if (force) salesErpMonths().forEach(add);
  return out;
}

function salesMonthSync(month, onProgress) {
  const active = salesMonthLocks.get(month);
  if (active) {
    if (onProgress) active.listeners.push(onProgress);
    return active.promise;
  }
  const entry = { listeners: [] };
  if (onProgress) entry.listeners.push(onProgress);
  const progress = detail => entry.listeners.slice().forEach(fn => {
    try { fn(detail); } catch (e) { /* 进度回调失败不应中断 ERP 同步 */ }
  });
  entry.promise = salesFromErp(month, progress).finally(() => {
    if (salesMonthLocks.get(month) === entry) salesMonthLocks.delete(month);
  });
  salesMonthLocks.set(month, entry);
  return entry.promise;
}

/* 统一同步中心调用：定时只跑本月+上月；force（统一中心手动触发）再补跑全部缓存月份，严格串行。
 * 月缓存仍由 salesFromErp 按 lastId 增量合并；force 仅扩大月份范围，不改变单月缓存策略。 */
async function runUnifiedSalesSync(force) {
  if (salesUnifiedPromise) return salesUnifiedPromise;
  const months = salesSyncMonths(!!force);
  const state = salesSyncState = {
    done: false, idle: false, running: true, unified: true, kind: 'unified', force: !!force, month: '', currentMonth: '',
    months: months.slice(), startedAt: Date.now(), pages: 0, scanned: 0, error: null, result: null
  };
  const run = (async function () {
    const results = [];
    for (const month of months) {
      state.month = month;
      state.currentMonth = month;
      state.pages = 0;
      state.scanned = 0;
      const result = await salesMonthSync(month, st => Object.assign(state, st));
      results.push({ month: month, added: result.added, scanned: result.scanned, fresh: result.fresh, pages: result.pages,
        men: result.rep.list.length, orders: result.rep.total.orders });
    }
    state.done = true;
    state.idle = true;
    state.running = false;
    state.finishedAt = Date.now();
    state.result = { force: !!force, months: results };
    return state.result;
  })();
  state.promise = run;
  salesUnifiedPromise = run;
  try {
    return await run;
  } catch (e) {
    state.done = true;
    state.idle = true;
    state.running = false;
    state.finishedAt = Date.now();
    state.error = e.message || String(e);
    throw e;
  } finally {
    if (salesUnifiedPromise === run) salesUnifiedPromise = null;
    if (state.promise === run) delete state.promise;
  }
}

function salesSyncStatus() {
  const s = salesSyncState;
  if (!s) return { done: true, idle: true };
  let result = null;
  if (s.done && s.result) {
    if (s.result.rep) {
      result = { added: s.result.added, fresh: s.result.fresh, men: s.result.rep.list.length, orders: s.result.rep.total.orders };
    } else if (Array.isArray(s.result.months)) {
      result = s.result.months.reduce((out, item) => {
        out.added += Number(item.added) || 0;
        out.men += Number(item.men) || 0;
        out.orders += Number(item.orders) || 0;
        out.fresh = out.fresh || !!item.fresh;
        return out;
      }, { added: 0, fresh: false, men: 0, orders: 0, months: s.result.months.length, force: !!s.result.force });
    }
  }
  return { done: s.done, idle: s.idle, running: !!s.running, unified: !!s.unified, kind: s.kind || 'manual',
    month: s.month, currentMonth: s.currentMonth || s.month, months: s.months, startedAt: s.startedAt,
    finishedAt: s.finishedAt, pages: s.pages, scanned: s.scanned, error: s.error, result: result };
}

async function salesFromErp(month, onProgress) {
  const [Y, M] = month.split('-').map(Number);
  const fromTs = new Date(Y, M - 1, 1).getTime();
  const untilTs = new Date(Y, M, 1).getTime();
  const cached = readSalesCache(month);
  const lastId = cached ? (cached.lastId || 0) : 0;
  const fresh = !cached;
  const rows = [];                                   // 这次拉到的新单（含作废，存起来便于以后增量）
  const fetchPage = pg => erp.api(DATA, '/order/saleorder/list?pageNum=' + pg + '&pageSize=100&orderByColumn=id&isAsc=desc').then(j => j.rows || []);
  let maxId = lastId, pages = 0;
  /* 串行翻页：每页按 id 倒序，遇到 id ≤ lastId 或 createTime < 本月 1 号就停 */
  for (let page = 1; page <= 400; page++) {
    const batch = await fetchPage(page);
    pages++;
    if (onProgress) onProgress({ pages: pages, scanned: rows.length });
    if (!batch.length) break;
    let stop = false;
    for (const x of batch) {
      const ts = erpTs(x);
      if (ts < fromTs) { stop = true; break; }                   // 翻到这个月之前了
      if (ts >= untilTs) continue;                                // 比这个月新的（当月同步时不会出现）
      if (Number(x.id) <= lastId) { stop = true; break; }          // 增量：拉到上次拉过的了
      const r = erpRow(x);
      rows.push(r);
      if (r.id > maxId) maxId = r.id;
    }
    if (stop || batch.length < 100) break;
  }
  /* 合并：旧缓存明细（去掉作废的） + 新单（去掉作废的）；按 erpCode 去重防重 */
  const seen = {};
  const all = [];
  ((cached && cached.all) || []).concat(rows).forEach(r => {
    const k = r.erpCode || String(r.id);
    if (seen[k]) return;
    seen[k] = 1;
    all.push(r);
  });
  all.sort((x, y) => x.id - y.id);
  const live = all.filter(r => !r.void);
  const rep = summarizeSales(month, live, { syncedAt: Date.now(), scanned: rows.length, added: rows.length, fresh: fresh, lastId: maxId });
  rep.all = all;                                    // 含作废的全量明细，给下次增量用
  writeSalesCache(rep);
  return { added: rows.length, scanned: rows.length, fresh: fresh, pages: pages, rep: summarizeSales(month, live, { syncedAt: rep.syncedAt, months: salesErpMonths() }) };
}

/* ---------- 统一 ERP 同步中心：单例串行任务，默认每 5 分钟一轮 ---------- */
let lastManualSyncAt = 0;
const syncCenter = syncModule.create({
  intervalMs: 5 * 60 * 1000,
  stateFile: path.join(DATA, 'sync', 'state.json'),
  tasks: [
    {
      id: 'crm', label: 'CRM 客户订单', intervalMs: 0,
      run: async function (ctx) {
        if (!crmSync || !crmSync.erpConfigured()) throw new Error('CRM ERP 账号还没配置');
        return crmSync.runUnifiedSync(!!ctx.force);
      }
    },
    {
      id: 'sales', label: 'Sales 业绩缓存', intervalMs: 0,
      run: async function (ctx) {
        if (!erp.status(DATA).configured) throw new Error('ERP 账号还没配置');
        return runUnifiedSalesSync(!!ctx.force);
      }
    },
    {
      id: 'stock', label: 'Stock 组版扣纸', intervalMs: 0,
      run: async function () {
        if (!stockSync || !stockSync.syncStatus().enabled) throw new Error('ERP 工单同步模块不可用或账号未配置');
        return stockSync.triggerSync(7);
      }
    }
  ]
});

function syncSource(id) {
  const state = syncCenter.status();
  const task = state.tasks[id] || {};
  const status = task.status === 'running' ? 'running' : task.status === 'error' ? 'error'
    : task.status === 'done' ? 'success' : task.status === 'skipped' ? 'success' : 'unknown';
  const result = task.lastResult;
  let message = task.error || '';
  if (!message && id === 'crm' && result) {
    const meta = result.result || {};
    message = result.skipped ? result.reason : (result.mode === 'incremental' ? '增量同步' : result.mode === 'full-fallback' ? '全量校准（增量回退）' : result.mode === 'full' ? '全量校准' : '已完成') +
      (meta.newOrders !== undefined ? ' · 新增订单 ' + meta.newOrders : meta.orders !== undefined ? ' · 客户 ' + meta.customers + ' / 订单 ' + meta.orders : '');
  } else if (!message && id === 'sales' && result) {
    message = (result.months || []).map(m => m.month + ' 新增 ' + m.added).join('；') || '销售缓存已更新';
  } else if (!message && id === 'stock' && result) {
    message = '组版工单 ' + result.total + ' 张 · 新扣 ' + result.deducted + ' · 跳过 ' + result.skipped;
  }
  return { status: status, updatedAt: task.lastAt || 0, lastSuccessAt: task.lastSuccessAt || 0,
    message: message, error: task.error || '' };
}

function unifiedSyncStatus() {
  const state = syncCenter.status();
  return {
    ok: true,
    intervalMs: state.intervalMs,
    running: state.running,
    trigger: state.trigger,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    nextRunAt: state.nextRunAt,
    lastError: state.lastError,
    currentTask: state.currentTask,
    progress: state.progress,
    sources: {
      crm: syncSource('crm'), sales: syncSource('sales'), stock: syncSource('stock')
    },
    tasks: Object.keys(state.tasks).reduce((out, id) => {
      const task = state.tasks[id];
      out[id] = { id: task.id, label: task.label, status: task.status, lastAt: task.lastAt,
        lastSuccessAt: task.lastSuccessAt, lastDurationMs: task.lastDurationMs, error: task.error || '' };
      return out;
    }, {})
  };
}

syncCenter.start(5000);

function send(res, code, body, head) {
  const h = Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }, head || {});
  res.writeHead(code, h);
  res.end(body);
}
function json(res, code, obj) { send(res, code, JSON.stringify(obj)); }

function readBody(req) {
  return new Promise(function (resolve, reject) {
    const chunks = [];
    let size = 0;
    req.on('data', function (c) {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', function () { resolve(Buffer.concat(chunks).toString('utf8')); });
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8'
};

/* ---------- 静态文件 ---------- */
/* base：从哪个目录取文件。默认是报价页面；客户跟进页面传它自己的目录 */
function serveStatic(req, res, url, base) {
  const dir = base || ROOT;
  let p;
  try { p = decodeURIComponent(url.pathname); }
  catch (e) { send(res, 400, '请求路径无效'); return; }
  p = p.replace(/\\/g, '/');
  if (p === '/' || p === '') p = '/index.html';
  const file = path.normalize(path.join(dir, p));
  const resolvedDir = path.resolve(dir);
  const resolvedFile = path.resolve(file);
  if ((resolvedFile !== resolvedDir && resolvedFile.indexOf(resolvedDir + path.sep) !== 0) || p.split('/').some(segment => segment.charAt(0) === '.')) { send(res, 403, '禁止访问'); return; }

  fs.stat(file, function (err, st) {
    if (err || !st.isFile()) { send(res, 404, '找不到页面'); return; }
    const ext = path.extname(file).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const versioned = /[?&]v=[^&]+/.test(url.search);        // 地址带版本号 → 内容不会变
    const etag = 'W/"' + st.size.toString(16) + '-' + st.mtimeMs.toString(16) + '"';
    if (req.headers['if-none-match'] === etag) { res.writeHead(304); res.end(); return; }

    const head = {
      'Content-Type': type, 'ETag': etag,
      'Cache-Control': ext === '.html' ? 'no-cache, no-store, must-revalidate'
        : versioned ? 'public, max-age=31536000, immutable' : 'no-cache',
      'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'strict-origin-when-cross-origin'
    };
    if (req.method === 'HEAD') { res.writeHead(200, Object.assign(head, { 'Content-Length': st.size })); res.end(); return; }
    fs.readFile(file, function (e2, buf) {
      if (e2) { send(res, 500, '读取失败'); return; }
      const gz = /\.(html|js|css|json|svg|txt)$/.test(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
      if (gz) {
        head['Content-Encoding'] = 'gzip';
        head['Vary'] = 'Accept-Encoding';
        zlib.gzip(buf, function (e3, z) { if (e3) { send(res, 500, '压缩失败'); return; } res.writeHead(200, head); res.end(z); });
      } else {
        head['Content-Length'] = buf.length;
        res.writeHead(200, head);
        res.end(buf);
      }
    });
  });
}

/* 同步进度给页面看的精简版 */
function syncStateView() {
  const s = salesSyncState;
  if (!s) return { done: true, idle: true };
  return { done: s.done, month: s.month, startedAt: s.startedAt, pages: s.pages, scanned: s.scanned, error: s.error,
    result: s.done && s.result ? { added: s.result.added, fresh: s.result.fresh, men: s.result.rep.list.length, orders: s.result.rep.total.orders } : null };
}

/* ---------- 接口 ---------- */
async function serveApi(req, res, url) {
  const m = url.pathname.match(/^\/api\/(search|quote|seq|erp|cost|sales|schedule|sync)(?:\/([a-z0-9-]+))?$/i);
  const route = m && m[1].toLowerCase();
  const arg = m && m[2];
  const jsonHead = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };

  if (route === 'sync' && req.method === 'GET' && arg === 'status') {
    if (!crmSync || !crmSync.isAdminRequest(req)) return json(res, 403, { ok: false, error: '请先用客户跟进主管账号登录后查看同步状态' });
    return json(res, 200, unifiedSyncStatus());
  }
  if (route === 'sync' && req.method === 'POST' && arg === 'run') {
    const origin = req.headers.origin;
    const referer = req.headers.referer;
    const sameOrigin = 'http://' + req.headers.host;
    const secureOrigin = 'https://' + req.headers.host;
    if (!origin || (origin !== sameOrigin && origin !== secureOrigin)) return json(res, 403, { ok: false, error: '同步请求必须来自本站' });
    if (!crmSync || !crmSync.isAdminRequest(req)) return json(res, 403, { ok: false, error: '请先用客户跟进主管账号登录后再同步' });
    if (!referer || !referer.startsWith(origin + '/')) return json(res, 403, { ok: false, error: '同步请求来源不匹配' });
    if (Date.now() - lastManualSyncAt < 15000) return json(res, 429, { ok: false, error: '操作太快，请稍后再试' });
    lastManualSyncAt = Date.now();
    const result = syncCenter.trigger('manual');
    return json(res, 202, Object.assign({ ok: true }, result));
  }

  if (route === 'search' && req.method === 'GET') {
    return json(res, 200, { ok: true, list: search(url.searchParams.get('q') || '') });
  }

  /* 业务员业绩
   *   src=local             报价系统里「下单ERP」成功的单（rec.data.erp）
   *   src=erp&month=YYYY-MM  ERP 该月生产单缓存（没缓存就提示去 /sync/）
   *   ERP 缓存统一由 /sync/ 的调度器更新；旧的 sync-erp / sync-progress 已停用 */
  if (route === 'sales' && req.method === 'GET' && arg === 'sync-erp') {
    return json(res, 410, { ok: false, error: '业绩同步入口已统一，请前往 /sync/ 操作' });
  }
  if (route === 'sales' && req.method === 'GET' && arg === 'sync-progress') {
    return json(res, 410, { ok: false, error: '业绩同步状态已统一，请前往 /sync/ 查看' });
  }
  if (route === 'sales' && req.method === 'GET') {
    const month = url.searchParams.get('month') || '';
    const src = url.searchParams.get('src') || 'local';
    /* 上月（环比用） */
    const prevOf = m => {
      if (!/^\d{4}-\d{2}$/.test(m)) return '';
      const d = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 2, 1);
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    };
    const detailOf = m => {
      if (src === 'erp') { const c = readSalesCache(m); return c ? attributeSales((c.all || []).filter(r => !r.void)) : null; }
      const rep = salesReport(m); return rep.details || [];
    };
    if (src === 'erp') {
      const m = /^\d{4}-\d{2}$/.test(month) ? month : ymdMonth();      // ERP 源必须按月看，默认本月
      const cached = readSalesCache(m);
       if (!cached) return json(res, 200, { ok: false, month: m, error: m.replace('-', ' 年 ') + ' 月还没从 ERP 拉过，请到「统一同步」页面检查' });
      const pm = prevOf(m), pc = pm ? readSalesCache(pm) : null;
      return json(res, 200, {
        ok: true,
        report: summarizeSales(m, (cached.all || []).filter(r => !r.void), { syncedAt: cached.syncedAt, months: salesErpMonths() }),
        prev: summarizeSales(pm, pc ? (pc.all || []).filter(r => !r.void) : [], { month: pm, empty: !pc })
      });
    }
    const report = salesReport(month);
    const pm = prevOf(month);
    return json(res, 200, { ok: true, report: report, prev: pm ? salesReport(pm) : null, prevMonth: pm });
  }

  /* 排单：只读印刷 ERP 生产单看板；服务端五分钟缓存，多页面共用一轮刷新。 */
  if (route === 'schedule' && req.method === 'GET' && !arg) {
    if (!req.headers.origin || (req.headers.origin !== 'http://' + req.headers.host && req.headers.origin !== 'https://' + req.headers.host)) {
      return json(res, 403, { ok: false, error: '排单数据只能从报价系统页面读取' });
    }
    return json(res, 200, scheduleBoard.read(url.searchParams.get('refresh') === '1'));
  }

  if (route === 'seq' && req.method === 'GET') {
    const d = /^\d{8}$/.test(url.searchParams.get('date') || '') ? url.searchParams.get('date') : ymd();
    return json(res, 200, { ok: true, next: nextSeq(d) });
  }

  /* 以下都是写操作或读单张：只接受本站页面发来的请求（别的网站不能借着用户的浏览器来读/删） */
  const origin = req.headers.origin;
  if (origin && origin !== 'http://' + req.headers.host && origin !== 'https://' + req.headers.host) {
    return json(res, 403, { ok: false, error: '不接受其他网站的请求' });
  }

  /* 成本参数快照：存到 DATA/cost_params.json（挂载进 docker 的 /data 卷，随容器持久化） */
  if (route === 'cost') {
    if (req.method === 'GET') {
      try { return json(res, 200, { ok: true, data: JSON.parse(fs.readFileSync(DATA + '/cost_params.json', 'utf8')) }); }
      catch (e) { return json(res, 200, { ok: true, data: null }); }
    }
    if (req.method === 'POST') {
      let body;
      try { body = JSON.parse(await readBody(req)); } catch (e) { return json(res, 400, { ok: false, error: '内容不是有效的数据' }); }
      if (!body || !body.gradients) return json(res, 200, { ok: false, error: '不是成本参数快照' });
      fs.writeFileSync(DATA + '/cost_params.json', JSON.stringify(body, null, 2));
      return json(res, 200, { ok: true });
    }
  }

  if (route === 'quote' && req.method === 'GET' && arg) {
    const f = recPath(arg);
    if (!f || !fs.existsSync(f)) return json(res, 404, { ok: false, error: '这张报价单不存在（可能已被删除）' });
    return fs.readFile(f, 'utf8', function (e, t) {
      if (e) return json(res, 500, { ok: false, error: '读取失败' });
      try { json(res, 200, { ok: true, record: JSON.parse(t) }); } catch (e2) { json(res, 500, { ok: false, error: '记录文件损坏' }); }
    });
  }

  if (route === 'quote' && req.method === 'POST') {
    let body;
    try { body = JSON.parse(await readBody(req)); } catch (e) { return json(res, 400, { ok: false, error: '内容不是有效的数据' }); }

    /* 只记 ERP 生产单号：{id, erp:{code,id,ts}} */
    if (body && body.id && body.erp && !body.data) {
      const f = recPath(String(body.id));
      if (!f || !fs.existsSync(f)) return json(res, 404, { ok: false, error: '这张报价单不存在' });
      try {
        const rec = JSON.parse(fs.readFileSync(f, 'utf8'));
        rec.data = rec.data || {};
        rec.data.erp = {
          code: String(body.erp.code || '').slice(0, 40),
          id: Number(body.erp.id) || 0,
          ts: Number(body.erp.ts) || Date.now(),
          /* 业绩表用：业务员 / 产品 / 订单名 / 数量 / 金额 */
          saleMan: String(body.erp.saleMan || '').slice(0, 20),
          name: String(body.erp.name || '').slice(0, 60),
          product: String(body.erp.product || '').slice(0, 30),
          qty: Number(body.erp.qty) || rec.qty || 0,
          money: Number(body.erp.money) || rec.total || 0
        };
        writeJson(f, rec);
        return json(res, 200, { ok: true, erp: rec.data.erp });
      } catch (e) { return json(res, 500, { ok: false, error: '保存失败' }); }
    }

    const d = body && body.data;
    const inputs = d && d.inputs;
    if (!inputs || typeof inputs !== 'object') return json(res, 400, { ok: false, error: '缺少报价内容' });

    const date = ymd();
    let no = String(body.no || '').trim();
    const taken = function (n) { return index.some(function (r) { return r.no === n; }); };
    const okNo = /^PC\d{8}-\d{3,6}$/.test(no);
    /* 没给单号、单号格式不对、或已被占用 → 重新分配一个 */
    if (!okNo || taken(no)) no = 'PC' + date + '-' + nextSeq(date);
    while (taken(no)) no = 'PC' + date + '-' + nextSeq(date);

    const ts = Date.now();
    const id = ts.toString(36) + crypto.randomBytes(3).toString('hex');
    const q = inputs.quote || {};
    const rec = {
      id: id, no: no, ts: ts,
      cust: String(q.customer || '').slice(0, 80),
      contact: String(q.contact || '').slice(0, 40),
      mode: inputs.mode === 'tea' ? 'tea' : 'cup',
      spec: String(body.spec || '').slice(0, 60),
      qty: Number(inputs.qty) || 0,
      total: Number(body.total) || 0,
      data: { inputs: inputs, cost: (d.cost && typeof d.cost === 'object') ? d.cost : {} }
    };
    writeJson(path.join(QDIR, id + '.json'), rec);
    indexAdd(rec);
    return json(res, 200, { ok: true, id: id, no: no, ts: ts });
  }

  if (route === 'quote' && req.method === 'DELETE' && arg) {
    const f = recPath(arg);
    if (!f || !fs.existsSync(f)) return json(res, 404, { ok: false, error: '这张报价单不存在（可能已被删除）' });
    fs.unlinkSync(f);
    const i = index.findIndex(function (r) { return r.id === arg; });
    if (i >= 0) index.splice(i, 1);
    return json(res, 200, { ok: true });
  }

  /* ---------- ERP（印刷生产系统）对接 ---------- */
  if (route === 'erp' && req.method === 'GET' && !arg) {
    const w = url.searchParams.get('w');
    if (w === 'config') return json(res, 200, { ok: true, config: erp.maskCfg(DATA) });
    if (w === 'customers') {
      const q = String(url.searchParams.get('q') || '').trim();
      if (!q) return json(res, 200, { ok: true, list: [] });
      try { return json(res, 200, { ok: true, list: await erp.findCustomers(DATA, q, 10) }); }
      catch (e) { return json(res, 200, { ok: false, error: e.message }); }
    }
    if (w === 'pk') {
      try { return json(res, 200, { ok: true, list: await erp.packages(DATA, Number(arg) || Number(url.searchParams.get('pid')) || 0) }); }
      catch (e) { return json(res, 200, { ok: false, error: e.message }); }
    }
    /* 该产品可选纸种（ERP 纸种库） */
    if (w === 'papers') {
      try { return json(res, 200, { ok: true, list: await erp.productPapers(DATA, Number(arg) || Number(url.searchParams.get('pid')) || 0) }); }
      catch (e) { return json(res, 200, { ok: false, error: e.message }); }
    }
    /* 业务员名单（ERP 系统用户） */
    if (w === 'saleman') {
      try { return json(res, 200, { ok: true, list: await erp.saleManList(DATA) }); }
      catch (e) { return json(res, 200, { ok: false, error: e.message }); }
    }
    if (w === 'meta') {
      try { return json(res, 200, { ok: true, products: await erp.products(DATA), config: erp.maskCfg(DATA) }); }
      catch (e) { return json(res, 200, { ok: false, error: e.message, config: erp.maskCfg(DATA) }); }
    }
    return json(res, 404, { ok: false, error: '没有这个接口' });
  }

  if (route === 'erp' && req.method === 'POST' && !arg) {
    let body3;
    try { body3 = JSON.parse(await readBody(req)); } catch (e) { return json(res, 400, { ok: false, error: '内容不是有效的数据' }); }
    /* 保存账号配置 */
    if (body3 && body3.config) {
      const c = erp.writeCfg(DATA, { url: body3.config.url, user: body3.config.user, pass: body3.config.pass || null });
      return json(res, 200, { ok: true, config: { url: c.url, user: c.user, configured: !!(c.user && c.pass) } });
    }
    /* 下单：body = { customer:{name,contact,mobile}|customId, order:{…ERP 字段…}, design:{name,b64,w,h}? } */
    if (body3 && body3.order) {
      try {
        const custIn = body3.customer || {};
        const custId = Number(body3.customId) || Number(custIn.customId) || 0;
        const cust = custId ? { id: custId, name: custIn.name || order.customer } :
          await erp.ensureCustomer(DATA, custIn);
        const order = body3.order;
        if (!order.productId) throw new Error('没有选产品');
        if (!order.orderQty) throw new Error('没有数量');
        if (!order.productMoney) throw new Error('没有金额');
        /* 正式下单（operate=1 是暂存，车间列表里看不到） */
        order.operate = 2;
        /* 工艺行：ERP 里别人下的单都带工序清单（印刷/模切/清废/上架/成型…），
           这行是 UI 前端拼的、不发就为空，这里按产品模板补齐 */
        if (!order.processList || !order.processList.length) {
          const tpl = await erp.processTemplate(DATA, order.productId);
          const skip = { '正印': 1, '反印': 1, '印刷要求': 1 };
          const rows = [];
          const push = function (r) {
            if (!r || rows.some(function (x) { return x.processId === r.processId; })) return;
            rows.push({ processName: r.processName, processId: r.processId, processValue: '',
              totalNum: order.orderQty, processType: 2, busiType: 0, processInfo: r.processName,
              stockFlag: 0, outFlag: 0, outNum: 0, lineNum: 50 });
          };
          tpl.forEach(function (r) { if (r.defaultFlag === 1 && !skip[r.processName]) push(r); });
          /* 工艺名已在 data.js 里与 ERP 工序名统一；这里只处理 ERP 没有的变体：
             烫银→ERP烫金工序、镭射膜→光膜；丝网/数码印刷是印刷方式，只进版面说明 */
          const craftMap = { '烫银': '烫金', '镭射膜': '光膜' };
          (body3.crafts || []).forEach(function (c) {
            const cn = craftMap[String(c || '').trim()] || String(c || '').trim();
            if (!cn) return;
            const free = tpl.filter(function (r) { return !skip[r.processName] && !rows.some(function (x) { return x.processId === r.processId; }); });
            /* 优先：工艺名打头（压纹（液压）→压纹），其次任意包含 */
            const hit = free.filter(function (r) { return cn === r.processName || cn.indexOf(r.processName) === 0; })[0] ||
              free.filter(function (r) { return r.processName.indexOf(cn) >= 0 || cn.indexOf(r.processName) >= 0; })[0];
            push(hit);
          });
          order.processList = rows;
        }
        /* 业务员：写进订单本身的 salMan/salId（ERP 空着就显示下单账号），同时随客户建档。
         * 创建人 createMan/createId 也写成所选业务员 —— 否则 ERP 列表「创建人/下单人」列显示的是
         * 我们系统登录 ERP 的账号（颜益国），业务员看起来像"选了慧慧还是颜益国" */
        const salName = String(body3.saleMan || custIn.saleMan || '').trim();
        if (salName) {
          order.salMan = salName;
          try {
            const u = (await erp.saleManList(DATA)).filter(function (x) { return x.name === salName; })[0];
            if (u) { order.salId = u.id; order.createMan = u.name; order.createId = u.id; }
          } catch (e) { /* 名单拉不到就只写名字 */ }
        }

        /* 纸种：确认框里选了就直接用；没选就按报价的克重（+纸名关键词）在 ERP 产品纸种库里匹配 */
        if (body3.paper && body3.paper.suttleId) {
          order.paperSuttle = body3.paper.name || '';
          order.suttleId = body3.paper.suttleId;
          order.paper = body3.paper.paperName || String(body3.paper.name || '').replace(/\d+g$/, '');
        }
        if (!order.suttleId) {
          const ps = (await erp.productPapers(DATA, order.productId)).filter(function (p) { return p && p.name && p.suttleId; });
          const gsm = Number(body3.paperGsm) || 0;
          const kw = String(body3.paperKw || '');
          const gsmOf = n => { const m = String(n || '').match(/(\d+)\s*g/i); return m ? Number(m[1]) : 0; };
          /* 老系统规则：先按纸种前缀（单淋膜/牛皮/金箔…）缩小范围，再取克重最接近的一档（没有正好的一样） */
          let pool = ps.filter(function (p) { return kw && String(p.name).indexOf(kw) === 0; });
          if (!pool.length) pool = ps.filter(function (p) { return kw && (String(p.name).indexOf(kw) >= 0 || String(p.paper || '').indexOf(kw) >= 0); });
          let pick = null;
          if (pool.length && gsm > 0) pick = pool.slice().sort(function (x, y) { return Math.abs(gsmOf(x.name) - gsm) - Math.abs(gsmOf(y.name) - gsm); })[0];
          pick = pick || pool[0] || ps.filter(function (p) { return p.def === 1; })[0] || ps[0];
          if (pick) { order.paperSuttle = pick.name; order.suttleId = pick.suttleId; order.paper = pick.paper || String(pick.name).replace(/\d+g$/, ''); }
        }
        /* 装箱名 + 默认物流/模房 */
        if (order.planVoList && order.planVoList.length) {
          const pk = await erp.packages(DATA, order.productId);
          order.planVoList.forEach(function (p) {
            if (!p.packageName) {
              const hit = pk.filter(function (x) { return x.goodId === p.packageId; })[0];
              if (hit) p.packageName = hit.name;
            }
          });
        }
        if (!order.logistics) order.logistics = body3.logistics || '创新物流';
        if (!order.mouldFactory) order.mouldFactory = '车间';
        /* 包装要求（packageInfo）：随单写入，普通下单流程 ERP 里就有这栏 */
        order.packageInfo = String(body3.packInfo || '').slice(0, 100) || null;
        /* 版面图 → ERP 的「对稿图」（proofImage，客户来稿那栏）。
         * 不再传设计稿库（filePath/thumb/fileName 是设计部门用的，下单时不该占）。
         * 只要有图就传，不看「需设计」 */
        if (body3.design && body3.design.b64) {
          const up = await erp.uploadProof(DATA, body3.design.name || 'layout.jpg', body3.design.b64);
          order.proofImage = up.url;
        }
        order.customId = cust.id;
        order.customer = cust.name;
        const made = await erp.createOrder(DATA, order);
        return json(res, 200, { ok: true, code: made.code, id: made.id, customer: cust.name, customId: cust.id });
      } catch (e) {
        return json(res, 200, { ok: false, error: e.message });
      }
    }
    return json(res, 400, { ok: false, error: '缺少下单内容' });
  }

  json(res, 404, { ok: false, error: '没有这个接口' });
}

function ymd() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);          // 按北京时间出日期
  return d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0');
}

/* ---------- 入口 ---------- */
const server = http.createServer(function (req, res) {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  if (url.pathname === '/healthz') return send(res, 200, 'ok\n', { 'Content-Type': 'text/plain' });

  /* 客户跟进：接口 /api/crm/*，页面 /crm/（去掉 /crm 前缀后从它自己的 public 目录取） */
  if (url.pathname.indexOf(CRM_API) === 0) {
    if (!crmApi) return json(res, 503, { ok: false, error: '客户跟进模块没有启动' });
    crmApi(req, res, url);
    return;
  }
  if (url.pathname.indexOf(SYNC_API) === 0) {
    serveApi(req, res, url).catch(function (e) {
      if (!res.headersSent) json(res, 500, { ok: false, error: e.message || '同步接口出错' });
    });
    return;
  }
  /* 纸库存：接口 /api/stock/*（页面在跟进系统里，见 server/crm/public） */
  if (url.pathname.indexOf(STOCK_API) === 0) {
    if (!stockApi) return json(res, 503, { ok: false, error: '纸库存模块没有启动' });
    (async function () {
      let body = null;
      if (req.method === 'POST') {
        try { body = JSON.parse(await readBody(req)); } catch (e) { body = null; }
      }
      try {
        await stockApi(req, res, url, body, '');
      } catch (e) {
        if (!res.headersSent) json(res, 500, { ok: false, error: '纸库存接口出错：' + e.message });
      }
    })();
    return;
  }
  if (url.pathname === CRM_WEB || url.pathname.indexOf(CRM_WEB + '/') === 0) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { send(res, 405, '不支持的方法'); return; }
    const rel = new URL(url.pathname.slice(CRM_WEB.length) || '/', 'http://localhost');
    rel.search = url.search;
    serveStatic(req, res, rel, path.join(__dirname, 'crm', 'public'));
    return;
  }
  if (url.pathname === SYNC_WEB || url.pathname.indexOf(SYNC_WEB + '/') === 0) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { send(res, 405, '不支持的方法'); return; }
    const rel = new URL(url.pathname.slice(SYNC_WEB.length) || '/', 'http://localhost');
    rel.search = url.search;
    serveStatic(req, res, rel, path.join(__dirname, 'sync', 'public'));
    return;
  }
  /* 纸库存：独立页面 /stock/（从报价页顶栏进，不依赖跟进系统账号） */
  if (url.pathname === STOCK_WEB || url.pathname.indexOf(STOCK_WEB + '/') === 0) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { send(res, 405, '不支持的方法'); return; }
    const rel = new URL(url.pathname.slice(STOCK_WEB.length) || '/', 'http://localhost');
    rel.search = url.search;
    serveStatic(req, res, rel, path.join(__dirname, 'stock', 'public'));
    return;
  }
  /* 排单：独立只读看板 /schedule/ */
  if (url.pathname === SCHEDULE_WEB || url.pathname.indexOf(SCHEDULE_WEB + '/') === 0) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { send(res, 405, '不支持的方法'); return; }
    const rel = new URL(url.pathname.slice(SCHEDULE_WEB.length) || '/', 'http://localhost');
    rel.search = url.search;
    serveStatic(req, res, rel, path.join(__dirname, 'schedule', 'public'));
    return;
  }
  /* 业务员业绩：独立页面 /sales/ */
  if (url.pathname === SALES_WEB || url.pathname.indexOf(SALES_WEB + '/') === 0) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { send(res, 405, '不支持的方法'); return; }
    const rel = new URL(url.pathname.slice(SALES_WEB.length) || '/', 'http://localhost');
    rel.search = url.search;
    serveStatic(req, res, rel, path.join(__dirname, 'sales', 'public'));
    return;
  }

  if (url.pathname.indexOf('/api/') === 0) {
    serveApi(req, res, url).catch(function (e) {
      if (e.message !== 'too large') console.error(e);
      if (!res.headersSent) json(res, e.message === 'too large' ? 413 : 500, { ok: false, error: e.message === 'too large' ? '内容太大' : '服务器出错了' });
    });
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { send(res, 405, '不支持的方法'); return; }
  serveStatic(req, res, url);
});

const n = rebuildIndex();
server.listen(PORT, '0.0.0.0', function () {
  console.log('纸杯报价系统已启动：端口 ' + PORT + '，数据目录 ' + DATA + '，已有报价单 ' + n + ' 张');
});
