/* ============================================================
 *  客户营销系统 · ERP 同步（只读，不依赖第三方包）
 *  从印刷 ERP（晨鹄）全量拉取客户档案和销售订单，落在 DATA 目录：
 *    DATA/erp.json        ERP 账号（不入 git）
 *    DATA/customers.json  客户档案（只留营销用得上的字段）
 *    DATA/orders.json     销售订单（只留营销用得上的字段）
 *    DATA/meta.json       上次同步时间、条数
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULT_URL = 'http://dhbz.chenhukeji.cn';
const PAGE = 2000;
const INCREMENTAL_PAGE = 500;
const REFRESH_ORDERS = 500;
const GAP = 150;                       // 每页之间歇一下，别把 ERP 拖慢
const sleep = ms => new Promise(r => setTimeout(r, ms));

let cfg = null;
let token = null;

function loadCfg(DATA) {
  if (cfg) return cfg;
  let f = {};
  try { f = JSON.parse(fs.readFileSync(path.join(DATA, 'erp.json'), 'utf8')); } catch (e) { /* 没配过 */ }
  cfg = {
    url: String(f.url || process.env.ERP_URL || DEFAULT_URL).replace(/\/+$/, ''),
    user: String(f.user || process.env.ERP_USER || ''),
    pass: String(f.pass || process.env.ERP_PASS || '')
  };
  return cfg;
}

/* 保存账号配置：pass 传 null 表示保持原密码 */
function writeCfg(DATA, patch) {
  const cur = Object.assign({}, loadCfg(DATA));
  ['url', 'user', 'pass'].forEach(function (k) {
    if (patch[k] !== undefined && patch[k] !== null) cur[k] = String(patch[k]).trim();
  });
  cfg = cur;
  token = null;
  fs.mkdirSync(DATA, { recursive: true });
  writeJson(path.join(DATA, 'erp.json'), cur);
  return cur;
}

function maskCfg(DATA) {
  const s = status(DATA);
  return Object.assign(s, { pass: s.configured ? '******' : '' });
}

function status(DATA) {
  const c = loadCfg(DATA);
  return { configured: !!(c.user && c.pass), url: c.url, user: c.user };
}

async function login(DATA) {
  const c = loadCfg(DATA);
  if (!c.user || !c.pass) throw new Error('ERP 账号还没配置');
  const r = await fetch(c.url + '/prod-api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: c.user, password: c.pass })
  });
  const j = await r.json().catch(() => ({}));
  if (!j.token) throw new Error('ERP 登录失败：' + (j.msg || ('HTTP ' + r.status)));
  token = j.token;
  return token;
}

/* 带 token 的 GET；401 重登一次 */
async function get(DATA, p, retried) {
  const c = loadCfg(DATA);
  if (!token) await login(DATA);
  const r = await fetch(c.url + '/prod-api' + p, { headers: { Authorization: 'Bearer ' + token } });
  if (r.status === 401 && !retried) { token = null; return get(DATA, p, true); }
  const j = await r.json().catch(() => { throw new Error('ERP 接口返回无效 JSON（' + p + '，HTTP ' + r.status + '）'); });
  if (!r.ok) throw new Error('ERP 接口请求失败（' + p + '）：HTTP ' + r.status + (j && j.msg ? ' ' + j.msg : ''));
  if (j.code && j.code !== 200) throw new Error('ERP 接口出错（' + p + '）：' + (j.msg || ''));
  return j;
}

/* 逐页拉完一个 list 接口；onPage 每页回调一次（用来显示进度） */
async function fetchAll(DATA, p, onPage) {
  const out = [];
  const seen = new Set();
  let total = null;
  for (let n = 1; n <= 10000; n++) {
    const j = await get(DATA, p + (p.indexOf('?') < 0 ? '?' : '&') + 'pageNum=' + n + '&pageSize=' + PAGE);
    const rows = j.rows;
    const pageTotal = Number(j.total);
    if (!Array.isArray(rows) || !Number.isSafeInteger(pageTotal) || pageTotal < 0) {
      throw new Error('ERP 全量分页返回格式异常（' + p + ' 第 ' + n + ' 页），未覆盖本地数据');
    }
    if (total === null) total = pageTotal;
    else if (pageTotal !== total) throw new Error('ERP 全量分页总数变化（' + p + '），未覆盖本地数据');
    const expected = Math.max(0, Math.min(PAGE, total - out.length));
    if (rows.length !== expected) throw new Error('ERP 全量分页条数不完整（' + p + ' 第 ' + n + ' 页，期望 ' + expected + ' 实际 ' + rows.length + '），未覆盖本地数据');
    for (const row of rows) {
      const id = Number(row && row.id);
      if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) {
        throw new Error('ERP 全量分页含无效或重复 id（' + p + ' 第 ' + n + ' 页），未覆盖本地数据');
      }
      seen.add(id);
    }
    out.push.apply(out, rows);
    if (onPage) onPage(out.length, total);
    if (out.length < total) await sleep(GAP);
    else return out;
  }
  throw new Error('ERP 全量同步超过分页安全上限（' + p + '），未覆盖本地数据');
}

const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
const str = v => (v == null ? '' : String(v)).trim();

function slimCustomer(x) {
  return {
    id: num(x.id), name: str(x.name), linkman: str(x.linkman), mobile: str(x.mobile),
    wx: str(x.wx), qq: str(x.qq), level: str(x.levelName), saleMan: str(x.saleMan),
    addr: str(x.receiveAddress), area: str(x.receiveArea), createMan: str(x.createMan),
    createTime: str(x.time), lastOrderTime: str(x.lastOrderTime), status: str(x.status)
  };
}

function slimOrder(x) {
  return {
    id: num(x.id), code: str(x.code), customId: num(x.customId), customer: str(x.customer),
    product: str(x.product), qty: num(x.orderQty), money: num(x.orderMoney),
    createTime: str(x.createTime), orderStatus: num(x.orderStatus), voidFlag: num(x.voidFlag),
    salMan: str(x.salMan), createMan: str(x.createMan), deliverTime: str(x.deliverTime)
  };
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj));
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (ignore) { /* 清理失败不覆盖原始错误 */ }
    throw e;
  }
}

function readIncrementalBase(file) {
  let rows;
  try { rows = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) {
    if (e.code === 'ENOENT') throw new Error('缺少本地订单历史，需先执行全量同步');
    throw new Error('本地订单历史读取失败，需先执行全量同步：' + e.message);
  }
  if (!Array.isArray(rows)) throw new Error('本地订单历史格式不对，需先执行全量同步');
  /* 合法的空历史（ERP 确实没有订单）允许增量：maxId=0、refreshFloor=0 会把第一页拉全 */
  if (!rows.length) return { rows: [], ids: new Set(), maxId: 0, refreshFloor: 0 };

  const ids = new Set();
  let maxId = 0;
  for (const row of rows) {
    const id = Number(row && row.id);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('本地订单历史含无效 id，需先执行全量同步');
    if (ids.has(id)) throw new Error('本地订单历史含重复 id ' + id + '，需先执行全量同步');
    ids.add(id);
    if (id > maxId) maxId = id;
  }
  const recent = rows.slice().sort((a, b) => Number(b.id) - Number(a.id)).slice(0, REFRESH_ORDERS);
  return { rows, ids, maxId, refreshFloor: Number(recent[recent.length - 1].id) };
}

/* 只拉最新订单及其附近的重叠区间。要求 ERP 按 id 严格倒序，否则不安全地写入历史。 */
async function fetchIncrementalOrders(DATA, base, onPage) {
  const collected = [];
  const seen = new Set();
  let total = null;
  let previousId = Infinity;
  for (let page = 1; ; page++) {
    const j = await get(DATA, '/order/saleorder/list?pageNum=' + page + '&pageSize=' + INCREMENTAL_PAGE);
    const rows = j.rows;
    const reportedTotal = Number(j.total);
    if (!Array.isArray(rows) || !Number.isSafeInteger(reportedTotal) || reportedTotal < 0) {
      throw new Error('ERP 订单分页返回格式异常（page ' + page + '），需回退全量同步');
    }
    if (total === null) total = reportedTotal;
    else if (reportedTotal !== total) throw new Error('ERP 订单总数在分页期间变化，需回退全量同步');

    const expected = Math.max(0, Math.min(INCREMENTAL_PAGE, total - (page - 1) * INCREMENTAL_PAGE));
    if (rows.length !== expected) throw new Error('ERP 订单分页条数异常（page ' + page + '，期望 ' + expected + '，实际 ' + rows.length + '），需回退全量同步');
    if (!rows.length && total > 0) throw new Error('ERP 订单分页提前结束（page ' + page + '），需回退全量同步');

    for (const row of rows) {
      const id = Number(row && row.id);
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error('ERP 订单分页含无效 id（page ' + page + '），需回退全量同步');
      if (id >= previousId || seen.has(id)) throw new Error('ERP 订单分页未按 id 严格倒序或出现重复 id（page ' + page + '），需回退全量同步');
      previousId = id;
      seen.add(id);
      collected.push(row);
    }
    if (onPage) onPage(collected.length, total);
    if (total === 0) return collected;                       // ERP 确实没有订单：空结果也是完整结果
    if (rows.length && Number(rows[rows.length - 1].id) <= base.refreshFloor) return collected;
    if (page * INCREMENTAL_PAGE >= total) throw new Error('ERP 订单分页未覆盖本地最近订单重叠区间，需回退全量同步');
    await sleep(GAP);
  }
}

/* 订单增量同步：客户留给每日 syncAll 校准，订单历史按 id 合并且不删除旧记录。 */
async function syncOrdersIncremental(OUT, onProgress, CFG) {
  const DATA = CFG || OUT;
  const say = m => { if (onProgress) onProgress(m); };
  const ordersFile = path.join(OUT, 'orders.json');
  const base = readIncrementalBase(ordersFile);

  say('开始拉增量订单（客户档案按每日全量校准计划保持不动）…');
  const fetched = await fetchIncrementalOrders(DATA, base, (a, b) => say('订单增量/重叠 ' + a + ' / ' + b));
  const byId = new Map(base.rows.map(row => [Number(row.id), row]));
  let newOrders = 0;
  for (const row of fetched) {
    const order = slimOrder(row);
    if (order.id > base.maxId && !base.ids.has(order.id)) newOrders++;
    byId.set(order.id, order);
  }
  const orders = Array.from(byId.values()).sort((a, b) => Number(b.id) - Number(a.id));
  say('新增订单 ' + newOrders + ' 条，历史订单共 ' + orders.length + ' 条');

  writeJson(ordersFile, orders);
  let oldMeta = {};
  try { oldMeta = JSON.parse(fs.readFileSync(path.join(OUT, 'meta.json'), 'utf8')) || {}; } catch (e) { /* 增量仍可继续，不伪造客户校准结果 */ }
  const meta = {
    ts: Date.now(), customers: Number(oldMeta.customers) || 0, orders: orders.length,
    fullAt: Number(oldMeta.fullAt) || Number(oldMeta.ts) || 0,
    incrementalDisabledUntil: Number(oldMeta.incrementalDisabledUntil) || 0,
    incrementalError: oldMeta.incrementalError || '',
    newOrders, customerCalibration: { mode: 'not-run', reason: '客户档案由每日 syncAll 全量校准；本次未触碰' }
  };
  writeJson(path.join(OUT, 'meta.json'), meta);
  return meta;
}

/* 全量同步。旧文件先留着，全部拉完才覆盖，中途失败不会把本地数据弄坏。
 * OUT = 数据写到哪；CFG = ERP 账号在哪（和报价系统共用 DATA/erp.json），不传就和 OUT 同一个目录 */
async function syncAll(OUT, onProgress, CFG) {
  const DATA = CFG || OUT;
  const say = m => { if (onProgress) onProgress(m); };

  say('拉取客户档案…');
  const cs = await fetchAll(DATA, '/base/visitors/list', (a, b) => say('客户 ' + a + ' / ' + b));
  const customers = cs.map(slimCustomer);
  say('客户 ' + customers.length + ' 个，开始拉订单…');

  const os = await fetchAll(DATA, '/order/saleorder/list', (a, b) => say('订单 ' + a + ' / ' + b));
  const orders = os.map(slimOrder);
  say('订单 ' + orders.length + ' 条');

  /* 三份文件先全部写成 .new，全部成功后再依次改名：
   * 任一步写失败都删掉 .new 并保留旧快照，不会留下「新客户配旧订单」。 */
  const meta = { ts: Date.now(), customers: customers.length, orders: orders.length, fullAt: Date.now() };
  const targets = [
    [path.join(OUT, 'customers.json'), customers],
    [path.join(OUT, 'orders.json'), orders],
    [path.join(OUT, 'meta.json'), meta]
  ].map(([file, obj]) => {
    const staged = file + '.' + process.pid + '.new';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(staged, JSON.stringify(obj));
    return [staged, file];
  });
  try {
    for (const [staged, file] of targets) fs.renameSync(staged, file);
  } catch (e) {
    for (const [staged] of targets) { try { fs.unlinkSync(staged); } catch (ignore) { /* 已改名或不存在 */ } }
    throw new Error('CRM 全量快照写入失败，已保留上一份数据：' + e.message);
  }
  return meta;
}

module.exports = { status, maskCfg, writeCfg, loadCfg, login, get, syncAll, syncOrdersIncremental };
