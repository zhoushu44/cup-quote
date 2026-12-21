/* ============================================================
 * 纸库存系统（并入报价系统）
 *   DATA/stock/state.json      库存 + 流水 + 已扣单号，三张表一次原子提交
 *     inventory [{ key, base, gsm, len, wid, name, qty, updated }]
 *     movements [{ id, ts, key, delta, kind, ref, by, note }]
 *     done      已扣过的 ERP/报价单号集合（防重复扣纸）
 *   旧版把三张表拆成三个文件，写一半失败会留下「库存已减、去重没记」，
 *   下一轮又扣一次。现在合并成单文件，一次 rename 要么全生效要么全不变；
 *   首次启动自动从旧文件迁移。
 *
 * key = base|gsm|len x wid   —— 与报价系统 paperStock 行的三元组一致
 *
 * 接口（由 server/server.js 挂到 /api/stock/*）：
 *   GET  /api/stock/list              库存列表（含低库存标记）
 *   GET  /api/stock/usage?days=7|30    近7/30天用纸统计（基于扣纸流水）
 *   POST /api/stock/set               直接改某行库存（记手工调整流水）
 *   POST /api/stock/add               入库（+N 张）
 *   GET  /api/stock/movements?limit=  最近流水
 *   POST /api/stock/deduct            按一张报价单的 cost.s 扣纸（下单ERP成功后调）
 *   POST /api/stock/sync-erp          已停用，同步统一由 /sync/ 触发（返回 410）
 *   GET  /api/stock/reorder-text      生成给纸厂的补货清单文本
 * ============================================================ */
const fs = require('fs');
const path = require('path');

const API = '/api/stock';
const DAYS7 = 7 * 86400000;

function num(v) { const n = parseFloat(v); return isFinite(n) ? n : 0; }
function readJson(f, dflt) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return dflt; } }
function writeJson(f, obj) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = f + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, f);
}

function mount(opts) {
  const dir = path.join(opts.data, 'stock');
  const stateF = path.join(dir, 'state.json');
  const invF = path.join(dir, 'inventory.json');
  const movF = path.join(dir, 'movements.json');
  const doneF = path.join(dir, 'done.json');
  const matsF = path.join(dir, 'materials.json');

  /* 严格读：文件不存在才用默认值；存在但坏了就抛错，绝不静默当成空库存 */
  function readStrict(file, dflt, label) {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); }
    catch (e) {
      if (e.code === 'ENOENT') return dflt;
      throw new Error(label + '读取失败：' + e.message);
    }
    try { return JSON.parse(raw); }
    catch (e) { throw new Error(label + '已损坏，请先从备份恢复再同步：' + e.message); }
  }
  const asArray = v => (Array.isArray(v) ? v : []);
  const asObject = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  function loadState() {
    let raw = null;
    try { raw = fs.readFileSync(stateF, 'utf8'); }
    catch (e) {
      if (e.code !== 'ENOENT') throw new Error('纸库存状态读取失败：' + e.message);
    }
    if (raw !== null) {
      let s;
      try { s = JSON.parse(raw); }
      catch (e) { throw new Error('纸库存 state.json 已损坏，请先从备份恢复再同步：' + e.message); }
      return { inventory: asArray(s.inventory), movements: asArray(s.movements), done: asObject(s.done) };
    }
    /* 首次运行：从旧版三个文件迁移一次 */
    return {
      inventory: asArray(readStrict(invF, [], '纸库存 inventory.json')),
      movements: asArray(readStrict(movF, [], '纸库存 movements.json')),
      done: asObject(readStrict(doneF, {}, '纸库存 done.json'))
    };
  }
  /* 单文件原子提交：库存、流水、去重表一次落盘 */
  function commit(s) {
    writeJson(stateF, { v: 2, ts: Date.now(), inventory: s.inventory, movements: s.movements, done: s.done });
  }
  const loadInv = () => loadState().inventory;
  const loadMov = () => loadState().movements;
  const loadDone = () => loadState().done;
  const loadMats = () => readJson(matsF, []);
  const AUTO_SYNC_INTERVAL_MS = 5 * 60 * 1000;
  const AUTO_SYNC_DAYS = 7;
  let syncInFlight = null;
  let autoSyncStatus = { enabled: !!opts.erpWorkorders, lastAt: 0, lastSuccessAt: 0, lastFailureAt: 0, lastResult: null, error: '' };

  const keyOf = (base, gsm, len, wid) => [base || 'cupstock', num(gsm), num(len), num(wid)].join('|');
  /* 材质中文名兜底（materials.json 里没有的用这个：组版工单进来的单淋膜/涂布等） */
  const MAT_CN = { cupstock: '口杯纸', danlinmo: '单淋膜', shuanglinmo: '双淋膜', white: '白卡纸', gold: '金箔纸', silver: '银箔纸', foil: '铝箔纸', corr: '瓦楞纸', kraft: '牛皮纸', coated: '涂布纸' };
  const nameOf = (base, gsm, len, wid) => {
    const mats = loadMats();
    const hit = mats.filter(x => x.base === base)[0];
    const nm = (hit && hit.name) || MAT_CN[base] || base;
    return nm + ' ' + num(len) + '×' + num(wid) + ' ' + num(gsm) + 'g';
  };

  function addMovement(list, m) {
    list.unshift(m);
    if (list.length > 4000) list.length = 4000;
  }

  /* ---------- 库存行：没有就建（数量 0） ---------- */
  function ensureRow(inv, base, gsm, len, wid) {
    const key = keyOf(base, gsm, len, wid);
    let r = inv.filter(x => x.key === key)[0];
    if (!r) {
      r = { key: key, base: base || 'cupstock', gsm: num(gsm), len: num(len), wid: num(wid),
            name: nameOf(base, gsm, len, wid), qty: 0, updated: Date.now() };
      inv.push(r);
    }
    return r;
  }

  /* ---------- 核心：按扣减清单入库/出库（共用） ----------
     s = loadState() 的整份快照 { inventory, movements, done }，调用方改完由 commit(s) 一次落盘
     items = [{ base, gsm, len, wid, sheets }]，sheets 为正数
     kind: 'order' 下单扣纸 / 'sync' 同步补扣 / 'adjust' 手工调整 / 'in' 入库 */
  function applyDelta(s, items, kind, ref, by) {
    const touched = [];
    items.forEach(it => {
      const r = ensureRow(s.inventory, it.base, it.gsm, it.len, it.wid);
      const delta = -Math.round(num(it.sheets));        // 库存减少
      r.qty = num(r.qty) + delta;
      r.updated = Date.now();
      addMovement(s.movements, { id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        ts: Date.now(), key: r.key, delta: delta, kind: kind, ref: ref || '', by: by || '',
        note: it.note || (it.base ? nameOf(it.base, it.gsm, it.len, it.wid) : '') });
      touched.push(r);
    });
    return touched;
  }

  /* ERP 组版工单同步：按工单号去重；同时运行的请求共享同一次结果，避免重复扣纸。 */
  async function syncWorkorders(days, who) {
    if (syncInFlight) return syncInFlight;
    syncInFlight = (async function () {
      if (!opts.erpWorkorders) throw new Error('ERP 工单同步模块不可用');
      const r = await opts.erpWorkorders(days);
      const orders = (r && r.list) || [];
      const s = loadState();
      const done = s.done;
      let changed = false;
      const results = []; let deductedCount = 0, skipCount = 0, unmatched = [], voidCount = 0;
      for (const w of orders) {
        if (num(w.voidFlag) === 1 || num(w.status) === 100) { voidCount++; continue; }
        const dkey = 'w:' + (w.name || w.code || w.id);
        if (done[dkey]) { skipCount++; continue; }
        const u = parseWorkorderPaper(w);
        if (!u.items.length) { unmatched.push({ name: w.name, remark: String(w.remark || '').slice(0, 60) }); results.push({ name: w.name, skip: '识别不出用纸' }); continue; }
        u.items.forEach(it => {
          const row = ensureRow(s.inventory, it.base, it.gsm, it.len, it.wid);
          const delta = -Math.round(num(it.sheets));
          row.qty = num(row.qty) + delta;
          row.updated = Date.now();
          addMovement(s.movements, { id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
            ts: Date.now(), key: row.key, delta: delta, kind: 'layout',
            ref: '组版 ' + (w.name || '') + (w.product ? ' ' + w.product : ''), by: who || '',
            note: it.note || nameOf(it.base, it.gsm, it.len, it.wid) });
          changed = true;
        });
        done[dkey] = Date.now();
        changed = true;
        deductedCount++;
        results.push({ name: w.name, deduct: u.items.map(x => nameOf(x.base, x.gsm, x.len, x.wid) + '×' + x.sheets) });
      }
      /* 库存、流水、去重一次写：写失败就整份不生效，下一轮重来也不会重复扣 */
      if (changed) commit(s);
      return { ok: true, total: orders.length, deducted: deductedCount, skipped: skipCount, voided: voidCount, unmatched: unmatched, results: results.slice(0, 80) };
    })();
    try { return await syncInFlight; }
    finally { syncInFlight = null; }
  }

  async function syncAndUpdateStatus(days, who) {
    try {
      const r = await syncWorkorders(days, who);
      const at = Date.now();
      autoSyncStatus = Object.assign({}, autoSyncStatus, {
        enabled: !!opts.erpWorkorders,
        lastAt: at,
        lastSuccessAt: at,
        lastResult: { total: r.total, deducted: r.deducted, skipped: r.skipped, voided: r.voided },
        error: ''
      });
      return r;
    } catch (e) {
      const at = Date.now();
      autoSyncStatus = Object.assign({}, autoSyncStatus, {
        enabled: !!opts.erpWorkorders,
        lastAt: at,
        lastFailureAt: at,
        lastResult: null,
        error: e.message || String(e)
      });
      throw e;
    }
  }

  function triggerSync(days) {
    const syncDays = Math.min(90, Math.max(1, num(days) || AUTO_SYNC_DAYS));
    return syncAndUpdateStatus(syncDays, 'sync-center');
  }

  function syncStatus() {
    return Object.assign({ intervalMs: AUTO_SYNC_INTERVAL_MS, days: AUTO_SYNC_DAYS }, autoSyncStatus);
  }

  /* ============================================================
   * 扣纸计算：与前端 cupPaperCalc 同一套公式（服务端复算）
   * cost = 报价单存的 cost.s 快照 { cupPaper, paperStock, paper(参数) }
   * 返回 [{ base, gsm, len, wid, sheets }]
   * ============================================================ */
  function calcSheets(cost, qty) {
    if (!cost || !cost.cupPaper) return { items: [], unknown: [] };
    qty = Math.round(num(qty));
    if (qty <= 0) return { items: [], unknown: [] };
    const stock = cost.paperStock || [];
    const cfg = cost.paper || {};
    const startN = num(cfg.lossStart) || 0;
    const byId = {};
    stock.forEach(p => { if (p && p.id) byId[p.id] = p; });
    const items = [];       // key -> 累计张数
    const unknown = [];     // 匹配不到纸库行的 paperId

    const push = (base, gsm, len, wid, sheets) => {
      const key = keyOf(base, gsm, len, wid);
      const hit = items.filter(x => x.key === key)[0];
      if (hit) hit.sheets += sheets;
      else items.push({ key: key, base: base, gsm: num(gsm), len: num(len), wid: num(wid), sheets: sheets });
    };

    Object.keys(cost.cupPaper).forEach(specId => {
      const cc = cost.cupPaper[specId];
      if (!cc || !cc.layers || specId.indexOf('tea') === 0) return;   // 茶叶杯不计纸（成品套装）
      (cc.layers || []).forEach((L, li) => {
        if (!L || !L.paperId) return;
        const p = byId[L.paperId];
        if (!p) { unknown.push(L.paperId); return; }
        const loss = Math.min(90, Math.max(0, num(L.loss) || num(cfg.lossDefault) || 8)) / 100;
        const pack = num(L.pack) > 0 ? Math.round(num(L.pack)) : autoPack(specId, p, cost.specDims && cost.specDims[specId]);
        if (!(pack > 0)) { console.error('DBG 拼版算不出 rp=', JSON.stringify(rp), 'sp.id=', sp.id); return; }                       // 拼版算不出（纸放不下扇片），跳过并记入未知
        const eff = pack * (1 - loss);
        let sheets = Math.ceil(qty / eff);
        if (li === 0) sheets += startN;                // 调机损耗只算在内层（每单固定浪费几张）
        push(p.base || 'cupstock', p.gsm, p.len, p.wid, sheets);
      });
    });
    return { items: items, unknown: unknown };
    /* 服务端自动拼版：与前端 autoPack 同公式（杯身扇片在整张纸上的排数） */
    function autoPack(specId, p, dims) {
      const sp = specOf(specId, dims);
      if (!sp) return 0;
      const L = num(p.len) || 787, W = num(p.wid) || 1092;
      const tw = Math.PI * num(sp.top), bw = Math.PI * num(sp.bottom);
      if (!(tw > 0) || !(bw > 0)) return 0;
      const avg = (tw + bw) / 2;
      const rowH = (Math.hypot(num(sp.height), (num(sp.top) - num(sp.bottom)) / 2) + num(cfg.fanRowExtra)) || 14;
      const rh = rowH;
      function one(A, B) {
        const cols = A >= tw ? 1 + Math.floor((A - tw) / avg) : 0;
        return cols * Math.floor(B / rh);
      }
      return Math.max(one(L, W), one(W, L));
    }
  }

  /* 杯型尺寸：specId 形如 ad-9-268 / hk-eu8 / mt-14；dims 是该杯型改过的尺寸 */
  let SPECS = opts.specs || [];
  function specOf(specId, dims) {
    const s = SPECS.filter(x => x.id === specId)[0];
    if (!s) return null;
    const d = dims || {};
    return { top: num(d.top) || num(s.top), bottom: num(d.bottom) || num(s.bottom), height: num(d.height) || num(s.height) };
  }

  /* ---------- HTTP ---------- */
  async function handleApi(req, res, url, body, who) {
    const p = url.pathname.slice(API.length) || '/';
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };

    if (req.method === 'GET' && (p === '/list' || p === '/')) {
      const inv = loadInv().slice().sort((a, b) => a.base.localeCompare(b.base) || a.gsm - b.gsm || a.len - b.len);
      return send(200, { ok: true, list: inv, matNames: loadMats(), paperCatalog: opts.paperCatalog || [],
        autoSync: syncStatus() });
    }
    /* 材质名单（报价系统「＋添加材质 / 改名」时同步过来；纸库存页面显示中文名用） */
    if (req.method === 'GET' && p === '/materials') return send(200, { ok: true, list: loadMats() });
    /* 近 N 个自然日用纸统计：扣纸流水(layout/sync/历史order)，排除手工库存调整和入库。 */
    if (req.method === 'GET' && p === '/usage') {
      const dayArg = url.searchParams.get('days');
      const rawDays = dayArg == null ? 7 : Number(dayArg);
      if (rawDays !== 7 && rawDays !== 30) return send(400, { ok: false, error: '统计天数只支持 7 或 30 天' });
      const days = rawDays;
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const from = new Date(today); from.setDate(from.getDate() - days + 1);
      const daily = [];
      const dayByDate = {};
      const ymd = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      for (let i = 0; i < days; i++) {
        const d = new Date(from); d.setDate(from.getDate() + i);
        const date = ymd(d);
        const item = { date: date, sheets: 0 };
        daily.push(item); dayByDate[date] = item;
      }
      const paperByKey = {};
      loadInv().forEach(r => {
        paperByKey[r.key] = { key: r.key, base: r.base, gsm: num(r.gsm), len: num(r.len), wid: num(r.wid),
          name: r.name || nameOf(r.base, r.gsm, r.len, r.wid), stock: num(r.qty), sheets: 0 };
      });
      const kinds = { layout: true, sync: true, order: true };
      loadMov().forEach(m => {
        const ts = num(m.ts);
        if (!kinds[m.kind] || !(num(m.delta) < 0) || ts < from.getTime() || ts >= today.getTime() + 86400000) return;
        const date = ymd(new Date(ts));
        const day = dayByDate[date];
        if (!day) return;
        const used = Math.abs(Math.round(num(m.delta)));
        day.sheets += used;
        let paper = paperByKey[m.key];
        if (!paper) {
          const parts = String(m.key || '').split('|');
          paper = paperByKey[m.key] = { key: m.key, base: parts[0] || '', gsm: num(parts[1]), len: num(parts[2]), wid: num(parts[3]),
            name: m.note || m.key, stock: 0, sheets: 0 };
        }
        paper.sheets += used;
      });
      const totalSheets = daily.reduce((sum, d) => sum + d.sheets, 0);
      const papers = Object.keys(paperByKey).map(key => {
        const r = paperByKey[key];
        const avgDaily = r.sheets / days;
        return Object.assign({}, r, { avgDaily: avgDaily, coverDays: avgDaily > 0 ? Math.max(0, r.stock) / avgDaily : null });
      }).sort((a, b) => b.sheets - a.sheets || a.name.localeCompare(b.name));
      return send(200, { ok: true, days: days, from: ymd(from), to: ymd(today), totalSheets: totalSheets,
        avgDaily: totalSheets / days, daily: daily, papers: papers });
    }
    if (req.method === 'POST' && p === '/materials') {
      const list = Array.isArray(body && body.list) ? body.list.filter(x => x && x.base) : [];
      writeJson(matsF, list);
      return send(200, { ok: true, count: list.length });
    }
    if (req.method === 'GET' && p === '/movements') {
      const limit = Math.min(500, Math.max(1, num(url.searchParams.get('limit')) || 100));
      return send(200, { ok: true, list: loadMov().slice(0, limit) });
    }
    /* 给纸厂的补货清单文本：张数向上取整到 1000 的整数倍（多送点没事），吨数按取整后的算 */
    if (req.method === 'GET' && p === '/reorder-text') {
      const inv = loadInv();
      const low = inv.filter(r => num(r.qty) <= 0);
      if (!low.length) return send(200, { ok: true, text: '库存都够，暂不需要补货。', count: 0 });
      const lines = ['【补货清单】' + new Date().toLocaleString('zh-CN', { hour12: false })];
      low.forEach(r => {
        const lack = Math.abs(Math.round(num(r.qty)));
        const buy = Math.ceil(lack / 1000) * 1000;               // 整千补（多送点没事）
        const area = r.len / 1000 * r.wid / 1000;                 // 一张纸 m²
        const grams = area * r.gsm * buy;                         // 取整后的总克数
        const tons = (grams / 1000000).toFixed(3);
        lines.push(r.name + '　补 ' + buy + ' 张（约 ' + tons + ' 吨）');
      });
      lines.push('请尽快安排送货，谢谢！');
      return send(200, { ok: true, text: lines.join('\n'), count: low.length });
    }

    if (req.method !== 'POST') return send(404, { ok: false, error: 'not found' });
    body = body || {};

    /* 直接改库存（手工调整） */
    if (p === '/set') {
      const s = loadState();
      const r = ensureRow(s.inventory, body.base, body.gsm, body.len, body.wid);
      const to = Math.round(num(body.qty));
      const delta = to - Math.round(num(r.qty));
      r.qty = to; r.updated = Date.now();
      if (delta !== 0) addMovement(s.movements, { id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        ts: Date.now(), key: r.key, delta: delta, kind: 'adjust', ref: '', by: who || '', note: '手工改库存' });
      commit(s);
      return send(200, { ok: true, row: r });
    }

    /* 入库 */
    if (p === '/add') {
      const s = loadState();
      const base = String(body.base || '').trim();
      const gsm = Math.round(num(body.gsm));
      const len = Math.round(num(body.len));
      const wid = Math.round(num(body.wid));
      const sheets = Math.round(num(body.sheets));
      if (!base || !(gsm > 0) || !(len > 0) || !(wid > 0)) return send(400, { ok: false, error: '材质、克重和开料尺寸不能为空' });
      if (!(sheets > 0)) return send(400, { ok: false, error: '张数要大于 0' });
      const touched = applyDelta(s, [{ base: base, gsm: gsm, len: len, wid: wid, sheets: -sheets }], 'in', body.ref, who);
      commit(s);
      return send(200, { ok: true, row: touched[0] });
    }

    /* 下单 ERP 不再扣纸（纸库存只跟「组版下达」联动）。接口保留，返回提示 */
    if (p === '/deduct') return send(200, { ok: true, skipped: true, msg: '纸库存按组版下达扣，下单不扣' });

    /* 保留旧客户端接口兼容；同步任务与状态更新复用统一调度入口。 */
    if (p === '/sync-erp' || p === '/sync-layout') {
      return send(410, { ok: false, error: '纸库存同步入口已统一，请前往 /sync/ 操作' });
    }

    return send(404, { ok: false, error: 'not found' });
  }

  /* 解析一张组版工单的实际用纸：
   *   remark「DL-3343-9盎司-11.30 共10万印5070张黄道领850x530x210 克@@加急」→ 单淋膜 850×530 210g × 5070 张
   *   张数：paperNum 优先，没有就从 remark 抓「印N张」
   *   尺寸克重：remark 里的「长x宽x克重」优先（排版人写的实际领纸），没有就用 paperWidth×paperHeight + paperSuttle 的克重
   *   材质：paper 字段「单淋膜」等；没有就从 paperSuttle 名字去克重 */
  function parseWorkorderPaper(w) {
    const r = String(w.remark || '');
    const items = [];
    const mz = r.match(/印\s*(\d+)\s*张/);
    const sheets = num(w.paperNum) > 0 ? Math.round(num(w.paperNum)) : (mz ? parseInt(mz[1], 10) : 0);
    if (!(sheets > 0)) return { items: items };
    const ms = r.match(/(\d{3,4})\s*[x×X*]\s*(\d{3,4})\s*[x×X*]\s*(\d{2,3})\s*(?:克|g)/i);
    let len = 0, wid = 0, gsm = 0;
    if (ms) { len = num(ms[1]); wid = num(ms[2]); gsm = num(ms[3]); }
    else {
      len = num(w.paperWidth); wid = num(w.paperHeight);
      const g = String(w.paperSuttle || '').match(/(\d{2,3})\s*g/i); gsm = g ? num(g[1]) : 0;
    }
    if (!(len > 0 && wid > 0 && gsm > 0)) return { items: items };
    /* 材质：paper 字段（「单淋膜」「白卡纸」「涂布纸」）→ 库存里的材质代码；认不出就用去掉克重的纸种名 */
    let base = String(w.paper || '').trim();
    if (!base) base = String(w.paperSuttle || '').replace(/\d+\s*g$/i, '').trim();
    base = base.replace(/纸$/, '');
    const code = { '单淋膜': 'danlinmo', '口杯': 'cupstock', '双淋膜': 'shuanglinmo', '白卡': 'white', '金箔': 'gold', '银箔': 'silver', '铝箔': 'foil', '牛皮': 'kraft', '涂布': 'coated', '瓦楞': 'corr' }[base] || base || 'cupstock';
    /* 开料长宽按大的在前（库存 key 统一 len≥wid） */
    const L = Math.max(len, wid), W = Math.min(len, wid);
    items.push({ key: keyOf(code, gsm, L, W), base: code, gsm: gsm, len: L, wid: W, sheets: sheets });
    return { items: items };
  }

  /* 按 ERP 订单猜杯型估纸（无对应报价单时的兜底）
   * ERP 的 product 字段很干净：9盎司 / 22中空 / 欧8中空 / 9.5外贴 / 欧8单层 */
  function calcByGuess(o) {
    const p = String(o.product || '').trim();
    if (!p) return { items: [], unknown: [] };
    const eu = /欧\s*8/.test(p);
    const hollow = /中空|双|瓦楞/.test(p);
    const waitie = /外贴/.test(p);
    const ozM = /(\d+(?:\.\d+)?)/.exec(p.replace(/欧\s*8/, '8'));
    const oz = num(ozM && ozM[1]);
    const gsmM = /(\d{3})\s*g/i.exec(String(o.name || '') + p);
    const gsm = num(gsmM && gsmM[1]) || 268;
    if (!(oz > 0)) return { items: [], unknown: [] };
    /* 找同盎司的杯型：欧8 优先匹配 eu- 前缀（欧8单层/欧8中空），外贴匹配 wai */
    let sp = null;
    const all = SPECS.slice();
    if (waitie) sp = all.filter(s => Math.abs(num(s.oz) - oz) < 0.01 && /外贴/.test(s.name || ''))[0];
    if (!sp && eu) sp = all.filter(s => Math.abs(num(s.oz) - 8) < 0.01 && /^eu-/.test(s.id || ''))[0] ||
      all.filter(s => Math.abs(num(s.oz) - 8) < 0.01 && /欧\s*8/.test(s.name || ''))[0];
    if (!sp) sp = all.filter(s => Math.abs(num(s.oz) - oz) < 0.01 && (!gsmM || num(s.defW) === gsm))[0] ||
      all.filter(s => Math.abs(num(s.oz) - oz) < 0.01)[0];
    if (!sp) { console.error('DBG 找不到杯型 oz=', oz, 'waitie=', waitie, 'eu=', eu); return { items: [], unknown: [] }; }
    /* 该杯型的默认纸（与前端首次打开时的默认配置一致） */
    const rows = (opts.defaultPaperFor ? opts.defaultPaperFor(sp.id, hollow, gsm) : []) || [];
    if (!rows.length) { console.error('DBG 没有默认纸 sp=', JSON.stringify(sp)); return { items: [], unknown: [] }; }
    const items = [];
    const need = Math.round(num(o.orderQty || o.qty));
    if (!(need > 0)) return { items: [], unknown: [] };
    rows.forEach((rp, i) => {
      const loss = 0.08;
      const pack = rp.pack || (opts.autoPackFor && opts.autoPackFor(sp, rp));
      if (!(pack > 0)) return;
      let sheets = Math.ceil(need / (pack * (1 - loss)));
      if (i === 0 && hollow) sheets *= 1;                    // 双层内层同样加调机损耗
      if (i === 0) sheets += (opts.startN ? num(opts.startN) : 0);
      const hit = items.filter(x => x.key === keyOf(rp.base, rp.gsm, rp.len, rp.wid))[0];
      if (hit) hit.sheets += sheets;
      else items.push({ key: keyOf(rp.base, rp.gsm, rp.len, rp.wid), base: rp.base, gsm: rp.gsm, len: rp.len, wid: rp.wid, sheets: sheets });
    });
    return { items: items, unknown: [] };
  }

  return { handleApi: handleApi, calcSheets: calcSheets, calcByGuess: calcByGuess, loadInv: loadInv, keyOf: keyOf, nameOf: nameOf, ensureRow: ensureRow,
    triggerSync: triggerSync, syncStatus: syncStatus };
}

module.exports = { mount: mount, API: API };
