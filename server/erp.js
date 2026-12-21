/* ============================================================
 * 印刷 ERP（晨鹄 dhbz.chenhukeji.cn）对接客户端（不依赖第三方包）
 *   登录 → 客户查询/新建 → 产品/装箱规格 → 下单（POST /order/saleorder）
 *   账号配置存在 DATA/erp.json（不入 git），也可用环境变量 ERP_URL/ERP_USER/ERP_PASS
 * 实测要点：
 *   · 登录无验证码：POST /prod-api/login {username,password} → {token}
 *   · 下单接口返回 {code:200,data:<订单id>}，单号要再查一次详情拿 code
 *   · 新建客户接口不返回 id，建完要按名称搜一遍拿 customId
 *   · 版面/工艺文本放 mainOrderInfo，装箱放 planVoList[{packageType:0,packageId,count,num}]
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULT_URL = 'http://dhbz.chenhukeji.cn';
let cfg = null;
let token = null;
let tokenTs = 0;

function loadCfg(DATA) {
  if (cfg) return cfg;
  let f = {};
  try { f = JSON.parse(fs.readFileSync(path.join(DATA, 'erp.json'), 'utf8')); } catch (e) { /* 没有配置文件就算了 */ }
  cfg = {
    url: String(f.url || process.env.ERP_URL || DEFAULT_URL).replace(/\/+$/, ''),
    user: String(f.user || process.env.ERP_USER || ''),
    pass: String(f.pass || process.env.ERP_PASS || '')
  };
  return cfg;
}

/* 保存配置：pass 传 null 表示保持原密码 */
function writeCfg(DATA, patch) {
  const cur = Object.assign({}, loadCfg(DATA));
  ['url', 'user', 'pass'].forEach(function (k) {
    if (patch[k] !== undefined && patch[k] !== null) cur[k] = String(patch[k]).trim();
  });
  cfg = cur;
  token = null;
  fs.mkdirSync(DATA, { recursive: true });
  const tmp = path.join(DATA, 'erp.json.' + process.pid + '.tmp');
  fs.writeFileSync(tmp, JSON.stringify(cur, null, 1));
  fs.renameSync(tmp, path.join(DATA, 'erp.json'));
  return cur;
}

function status(DATA) {
  const c = loadCfg(DATA);
  return { configured: !!(c.user && c.pass), url: c.url, user: c.user };
}

function maskCfg(DATA) {
  const s = status(DATA);
  return Object.assign(s, { pass: s.configured ? '******' : '' });
}

async function login(DATA) {
  const c = loadCfg(DATA);
  if (!c.user || !c.pass) throw new Error('ERP 账号还没配置');
  const r = await fetch(c.url + '/prod-api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: c.user, password: c.pass })
  });
  const j = await r.json().catch(function () { return {}; });
  if (!j.token) throw new Error('ERP 登录失败：' + (j.msg || ('HTTP ' + r.status)));
  token = j.token;
  tokenTs = Date.now();
  tokenGen++; /* 换过 token 了：让还拿着旧 token 的并发请求知道该复用而不是再登一次 */
  return token;
}

/* 带 token 的 GET/POST；令牌失效（登录过期）时重登一次再试。
 * 并发请求（业绩同步一次拉多页）时共用一次登录，不要各自去登 */
let loginP = null;
let tokenGen = 0; /* 登录() 里 +1；用来判断「从我发请求到现在，token 有没有被换过」 */
async function ensureLogin(DATA) {
  if (token) return token;
  if (!loginP) loginP = login(DATA).finally(function () { loginP = null; });
  return loginP;
}

/* 令牌失效：只有「从我发请求到现在没人登录过」才作废 token 去重登；
 * 已经有人刷过 token 的（并发请求），直接用新的，避免 N 个并发请求各登一次 */
async function relogin(DATA, usedGen) {
  if (tokenGen === usedGen) token = null;
  return ensureLogin(DATA);
}

/* 响应体算不算「令牌失效」：
 *   ① 真 HTTP 401；
 *   ② 若依把 401 塞在 HTTP 200 的响应体里（线上实测就是这个形状，只判断 status 会一直失败不重登）：
 *      {"msg":"请求访问:/base/product/list，认证失败，无法访问系统资源","code":401}
 *   ③ 兜底：msg 或原始响应文本里带「认证失败」 */
function isAuthFail(r, j, raw) {
  if (r.status === 401) return true;
  if (j && Number(j.code) === 401) return true;
  const msg = String((j && (j.msg || j.message)) || '');
  if (/认证失败/.test(msg)) return true;
  return /认证失败/.test(String(raw || '').slice(0, 600));
}

async function api(DATA, p, opt, retried) {
  const c = loadCfg(DATA);
  const used = await ensureLogin(DATA);
  const usedGen = tokenGen;
  const o = Object.assign({}, opt || {});
  o.headers = Object.assign({ Authorization: 'Bearer ' + used }, o.headers || {});
  const r = await fetch(c.url + '/prod-api' + p, o);
  /* 整块读一次：既要判 401，也要留给正常分支解析，避免重复读 body */
  let raw = '';
  try { raw = await r.text(); } catch (e) { raw = ''; }
  let j = {};
  try { j = raw ? JSON.parse(raw) : {}; } catch (e) { j = {}; }
  if (!j || typeof j !== 'object') j = {};
  if (isAuthFail(r, j, raw)) {
    if (!retried) {
      await relogin(DATA, usedGen);
      return api(DATA, p, opt, true);
    }
    /* 重登后仍认证失败：抛清晰错误，不再重试（绝不进死循环） */
    const e = new Error('ERP 接口出错（' + p + '）：' +
      (String(j.msg || j.message || '') || 'ERP 登录已失效，重新登录后仍认证失败') + ' ' +
      (raw ? String(raw).slice(0, 300) : ('HTTP ' + r.status)));
    e.erp = true;
    e.code = 401;
    e.authFailed = true;
    throw e;
  }
  if (j.code && j.code !== 200) {
    const e = new Error('ERP 接口出错（' + p + '）：' + (j.msg || '') + ' ' + JSON.stringify(j).slice(0, 300));
    e.erp = true;
    throw e;
  }
  return j;
}

/* ---------- 客户（往来单位） ---------- */
async function findCustomers(DATA, name, limit) {
  const j = await api(DATA, '/base/visitors/listType?pageNum=1&pageSize=' + (limit || 10) +
    '&visitorType%5B0%5D=0&ywFlag=0&status=0&name=' + encodeURIComponent(name));
  return (j.rows || []).map(function (x) {
    return { id: x.id, name: x.name, linkman: x.linkman || '', mobile: x.mobile || x.receiveMobile || '', level: x.levelName || '', saleMan: x.saleMan || '', address: x.receiveAddress || '', area: x.receiveArea || '' };
  });
}

async function ensureCustomer(DATA, info) {
  const name = String((info && info.name) || '').trim();
  if (!name) throw new Error('客户名称不能为空');
  const found = await findCustomers(DATA, name, 10);
  const exact = found.filter(function (x) { return x.name === name; });
  if (exact.length) return exact[0];
  /* 没有完全同名的 → 新建一个（等级固定普通客户 4），建完再搜拿 id。
     手机 / 收货地址 / 业务员有就一并带上（ERP 客户档案实测都支持） */
  const recv = String((info && info.receiveAddress) || '').trim();
  await api(DATA, '/base/visitors', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json;charset=UTF-8' },
    body: JSON.stringify({
      visitorType: 0, name: name, customType: 3, level: 4, category: '1', status: '0',
      linkman: String((info && info.contact) || '').slice(0, 40) || null,
      mobile: String((info && info.mobile) || '').slice(0, 20) || null,
      receiveAddress: recv.slice(0, 120) || null,
      receiver: recv ? (String((info && info.contact) || '').slice(0, 40) || null) : null,
      receiveMobile: recv ? (String((info && info.mobile) || '').slice(0, 20) || null) : null,
      saleMan: String((info && info.saleMan) || '').slice(0, 40) || null,
      remark: '由报价系统自动创建'
    })
  });
  const again = await findCustomers(DATA, name, 10);
  const made = again.filter(function (x) { return x.name === name; })[0];
  if (!made) throw new Error('客户已创建但搜不到（' + name + '），请到 ERP 里确认');
  return made;
}

/* 业务员名单（ERP 系统用户，{id, name}） */
async function saleManList(DATA) {
  const j = await api(DATA, '/system/user/list?pageSize=500');
  return (j.rows || []).filter(function (u) { return u && u.nickName && u.status !== '1'; })
    .map(function (u) { return { id: u.userId, name: u.nickName, status: u.status }; });
}

/* ---------- 产品 / 装箱规格 ---------- */
async function products(DATA) {
  const j = await api(DATA, '/base/product/list?pageNum=1&pageSize=300&status=1');
  return (j.rows || []).map(function (x) { return { id: x.id, name: x.name, type: x.type }; });
}

async function packages(DATA, productId) {
  const j = await api(DATA, '/base/productpackage/list?productId=' + productId + '&pageSize=2000');
  return (j.rows || []).filter(function (x) { return x.category === 1; }).map(function (x) {
    return { goodId: x.goodId, name: x.name, per: x.defautCount, bagType: x.bagType || 0 };
  });
}

/* ---------- 下单 ---------- */
/* ERP 后端对缺字段很敏感（null 直接 500），所以先垫上「普通下单」表单的完整默认模型，
   调用方只覆盖要改的字段。默认模型来自 ERP 页面表单导出（不含任何客户/订单数据）。 */
let ORDER_DEFAULTS = null;
function orderDefaults(DATA) {
  if (ORDER_DEFAULTS) return ORDER_DEFAULTS;
  try { ORDER_DEFAULTS = JSON.parse(fs.readFileSync(path.join(__dirname, 'erp-order-defaults.json'), 'utf8')); }
  catch (e) { ORDER_DEFAULTS = {}; }
  return ORDER_DEFAULTS;
}

async function createOrder(DATA, body) {
  const payload = Object.assign({}, orderDefaults(DATA), body);
  const j = await api(DATA, '/order/saleorder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json;charset=UTF-8' },
    body: JSON.stringify(payload)
  });
  const id = j.data;
  if (!id) throw new Error('ERP 没有返回订单 id：' + JSON.stringify(j).slice(0, 200));
  let code = '';
  try {
    const d = (await api(DATA, '/order/saleorder/' + id)).data || {};
    code = d.code || '';
  } catch (e) { /* 单号拿不到不挡成功 */ }
  return { id: id, code: code };
}

/* ---------- 对稿图（客户来稿）上传 ----------
 * 通用上传 /common/upload（若依），返回 {url, fileName, newFileName}；订单上写 proofImage 字段。
 * 和「设计稿」不同：设计稿进设计稿库（filePath/thumb，设计部门用），对稿图是客户给的图，印刷对稿用 */
async function uploadProof(DATA, name, b64, retried) {
  const c = loadCfg(DATA);
  const used = await ensureLogin(DATA);
  const usedGen = tokenGen;
  const buf = Buffer.from(String(b64).replace(/^data:[^,]+,/, ''), 'base64');
  const boundary = '----qp' + Date.now().toString(36);
  const head = Buffer.from(
    '--' + boundary + '\r\n' +
    'Content-Disposition: form-data; name="file"; filename="' + String(name || 'proof.jpg').replace(/"/g, '') + '"\r\n' +
    'Content-Type: image/jpeg\r\n\r\n', 'utf8');
  const tail = Buffer.from('\r\n--' + boundary + '--\r\n', 'utf8');
  const body = Buffer.concat([head, buf, tail]);
  const r = await fetch(c.url + '/prod-api/common/upload', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + used, 'Content-Type': 'multipart/form-data; boundary=' + boundary },
    body: body
  });
  let raw = '';
  try { raw = await r.text(); } catch (e) { raw = ''; }
  let j = {};
  try { j = raw ? JSON.parse(raw) : {}; } catch (e) { j = {}; }
  if (isAuthFail(r, j, raw)) {
    if (!retried) { await relogin(DATA, usedGen); return uploadProof(DATA, name, b64, true); }
    const ae = new Error('对稿图上传失败：ERP 登录已失效，重新登录后仍认证失败');
    ae.erp = true; ae.code = 401; ae.authFailed = true;
    throw ae;
  }
  if (j.code !== 200 || !j.fileName) throw new Error('对稿图上传失败：' + JSON.stringify(j).slice(0, 200));
  // 普通上传返回的 url 可能缺少 /prod-api，浏览器访问会 404；fileName 才是 ERP 组件使用的路径。
  // 使用可直接访问的绝对地址，兼容 ERP 中直接将 proofImage 用作 img src 的页面。
  const filePath = String(j.fileName);
  const url = /^https?:\/\//i.test(filePath) ? filePath : c.url + (filePath.indexOf('/prod-api/') === 0 ? '' : '/prod-api') + (filePath.charAt(0) === '/' ? '' : '/') + filePath;
  return { url: url, fileName: filePath, originalFilename: j.originalFilename || name };
}

/* ---------- 设计稿（版面图）上传 ---------- */
/* 单文件，multipart 字段名必须是 file；返回 {url, originalFilename} */
async function uploadDesign(DATA, name, b64, retried) {
  const c = loadCfg(DATA);
  const used = await ensureLogin(DATA);
  const usedGen = tokenGen;
  const buf = Buffer.from(String(b64).replace(/^data:[^,]+,/, ''), 'base64');
  const boundary = '----qs' + Date.now().toString(36);
  const head = Buffer.from(
    '--' + boundary + '\r\n' +
    'Content-Disposition: form-data; name="file"; filename="' + String(name || 'layout.jpg').replace(/"/g, '') + '"\r\n' +
    'Content-Type: image/jpeg\r\n\r\n', 'utf8');
  const tail = Buffer.from('\r\n--' + boundary + '--\r\n', 'utf8');
  const body = Buffer.concat([head, buf, tail]);
  const r = await fetch(c.url + '/prod-api/design/design/uploadFile', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + used, 'Content-Type': 'multipart/form-data; boundary=' + boundary },
    body: body
  });
  let raw = '';
  try { raw = await r.text(); } catch (e) { raw = ''; }
  let j = {};
  try { j = raw ? JSON.parse(raw) : {}; } catch (e) { j = {}; }
  if (isAuthFail(r, j, raw)) {
    if (!retried) { await relogin(DATA, usedGen); return uploadDesign(DATA, name, b64, true); }
    const ae = new Error('版面图上传失败：ERP 登录已失效，重新登录后仍认证失败');
    ae.erp = true; ae.code = 401; ae.authFailed = true;
    throw ae;
  }
  if (!j.url) throw new Error('版面图上传失败：' + JSON.stringify(j).slice(0, 200));
  return { url: j.url, originalFilename: j.originalFilename || name, fileName: Buffer.from(String(name || 'layout.jpg'), 'utf8').toString('base64') };
}

/* ---------- 工序模板 / 纸种库 ---------- */
/* 产品的默认工序模板（defaultFlag=1 的项就是 UI 新建订单时预选中的工艺行） */
async function processTemplate(DATA, productId) {
  const j = await api(DATA, '/base/process/getProcessList?productId=' + productId);
  return j.data || [];
}

/* 产品可选纸种：[{suttleId, name 如「白卡268g」, paper 如「白卡纸」}，defaultFlag=1 是默认] */
async function productPapers(DATA, productId) {
  const j = await api(DATA, '/base/productpaper/list?productId=' + productId + '&pageSize=200');
  return (j.rows || []).map(function (r) {
    return { suttleId: r.suttleId, name: r.suttleName || r.name, paper: r.paperName || '', def: r.defaultFlag };
  });
}

module.exports = {
  status: status, maskCfg: maskCfg, writeCfg: writeCfg,
  login: login, findCustomers: findCustomers, ensureCustomer: ensureCustomer,
  products: products, packages: packages, createOrder: createOrder, uploadDesign: uploadDesign,
  processTemplate: processTemplate, productPapers: productPapers, saleManList: saleManList,
  api: api, uploadProof: uploadProof
};
