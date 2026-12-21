/* ============================================================
 * 生产排单看板：只读拉取 ERP 已建销售生产单的前置阶段。
 * 页面 /schedule/，接口 GET /api/schedule。
 * 不创建/修改 ERP 订单；服务端 5 分钟缓存，避免多个页面重复扫 ERP。
 * ============================================================ */
'use strict';

const REFRESH_MS = 5 * 60 * 1000;
const ERROR_RETRY_MS = 60 * 1000;
const PAGE_SIZE = 100;
const MAX_PAGES = 200;
const LOOKBACK_DAYS = 60;
const ORDER_STAGES = {
  0: '待接单', 15: '设计分配', 20: '定稿', 25: '审核', 30: '组版', 40: '外发',
  50: '印刷', 53: '上光', 54: '液压', 60: '覆膜', 70: 'UV', 90: '烫金', 100: '压纹',
  150: '模切', 200: '清废', 250: '上架', 600: '成型'
};
const CRAFTS = [
  { id: 'print', name: '印刷', re: /印刷|正印|反印/i },
  { id: 'foil', name: '烫金', re: /烫金|烫银|烫印/ },
  { id: 'hydraulic', name: '液压 / 压纹', re: /液压|压纹|击凸|凹凸/ },
  { id: 'gloss', name: '上光', re: /上光/ },
  { id: 'uv', name: 'UV', re: /(?:局部\s*)?\bUV\b/i },
  { id: 'film', name: '覆膜 / 光膜', re: /覆膜|哑膜|亮膜|光膜|镭射膜/ },
  { id: 'diecut', name: '模切', re: /模切|冲切/ },
  { id: 'waste', name: '清废', re: /清废/ },
  { id: 'shelf', name: '上架', re: /上架/ },
  { id: 'forming', name: '成型', re: /成型|成杯/ }
];

function str(value, max) { return String(value == null ? '' : value).trim().slice(0, max || 500); }
function parseTime(value) {
  const text = str(value, 40);
  if (!text) return 0;
  const normalized = text.replace(' ', 'T');
  const withZone = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(normalized) ? normalized + '+08:00' : normalized;
  const stamp = new Date(withZone).getTime();
  return Number.isFinite(stamp) ? stamp : 0;
}
function cupInfo(order) {
  const raw = str(order.product, 80) || str(order.productSize, 80) || str(order.name, 120);
  const eu = raw.match(/欧\s*(\d+(?:\.\d+)?)/i);
  const oz = eu ? eu[1] : ((raw.match(/(\d+(?:\.\d+)?)/) || [])[1] || '');
  return {
    text: raw || '未识别规格',
    group: oz ? (eu ? '欧' + oz : oz + '盎司') : '其他规格',
    structure: /外贴/.test(raw) ? '外贴' : (/瓦楞/.test(raw) ? '瓦楞' : (/中空|双层/.test(raw) ? '中空' : '单层'))
  };
}
function craftIds(order) {
  const processList = Array.isArray(order.processList) ? order.processList.map(x => x && (x.processName || x.name || x.processInfo)).join(' ') : '';
  const text = [order.processInfo, order.mainOrderInfo, order.layoutProcess, processList].map(x => str(x, 1200)).join(' ');
  const ids = Array.from(new Set(CRAFTS.filter(x => x.re.test(text)).map(x => x.id)));
  const stageCraft = { 50: 'print', 53: 'gloss', 54: 'hydraulic', 60: 'film', 70: 'uv', 90: 'foil', 100: 'hydraulic', 150: 'diecut', 200: 'waste', 250: 'shelf', 600: 'forming' }[Number(order.orderStatus)];
  if (stageCraft && ids.indexOf(stageCraft) < 0) ids.push(stageCraft);
  return ids;
}
function normalize(order) {
  if (order.orderStatus === undefined || order.orderStatus === null || order.orderStatus === '') return null;
  const status = Number(order.orderStatus);
  if (!Number.isInteger(status) || status < 0 || status > 600 || Number(order.voidFlag) === 1) return null;
  const cup = cupInfo(order);
  return {
    id: Number(order.id) || 0,
    code: str(order.code, 60),
    name: str(order.name, 120) || str(order.code, 60) || '未命名订单',
    customer: str(order.customer, 100),
    product: cup.text,
    sizeGroup: cup.group,
    structure: cup.structure,
    qty: Number(order.orderQty || order.totalNum) || 0,
    status: status,
    statusName: ORDER_STAGES[status] || ('其他阶段 ' + status),
    createTime: str(order.createTime, 40),
    deliverTime: str(order.deliverTime || order.trueDeliverTime, 40),
    mainOrderInfo: str(order.mainOrderInfo, 1000),
    processInfo: str(order.processInfo, 1000),
    craftIds: craftIds(order),
    image: str(order.proofImage || order.thumb || order.filePath || order.orderPath, 1200)
  };
}

function mount(opts) {
  const data = opts.data;
  const erp = opts.erp;
  let cache = { updatedAt: 0, scanned: 0, list: [], error: '' };
  let lastAttemptAt = 0;
  let inFlight = null;

  async function refresh() {
    const cutoff = Date.now() - LOOKBACK_DAYS * 86400000;
    const latestAllowed = Date.now() + 8 * 3600000;
    const all = [];
    let scanned = 0;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const j = await erp.api(data, '/order/saleorder/list?pageNum=' + page + '&pageSize=' + PAGE_SIZE + '&orderByColumn=id&isAsc=desc');
      const rows = Array.isArray(j.rows) ? j.rows : [];
      scanned += rows.length;
      if (!rows.length) break;
      rows.forEach(function (row) {
        const ts = parseTime(row.createTime);
        const status = Number(row.orderStatus);
        if ((!ts || (ts >= cutoff && ts <= latestAllowed)) && row.orderStatus !== undefined && row.orderStatus !== null && row.orderStatus !== '' && Number.isInteger(status) && status >= 0 && status <= 600 && Number(row.voidFlag) !== 1) {
          const normalized = normalize(row);
          if (normalized) all.push(normalized);
        }
      });
      const oldest = parseTime(rows[rows.length - 1].createTime);
      if (rows.length < PAGE_SIZE || (oldest && oldest < cutoff)) break;
    }
    all.sort(function (a, b) {
      const dueA = parseTime(a.deliverTime) || Number.MAX_SAFE_INTEGER;
      const dueB = parseTime(b.deliverTime) || Number.MAX_SAFE_INTEGER;
      return dueA - dueB || (parseTime(b.createTime) - parseTime(a.createTime));
    });
    cache = { updatedAt: Date.now(), scanned: scanned, list: all, error: '' };
  }

  function read(force) {
    const now = Date.now();
    const stale = !cache.updatedAt || now - cache.updatedAt >= REFRESH_MS;
    const retryAllowed = !cache.error || now - lastAttemptAt >= ERROR_RETRY_MS;
    if ((force || (stale && retryAllowed)) && !inFlight) {
      lastAttemptAt = now;
      if (cache.error) cache = Object.assign({}, cache, { error: '' });
      inFlight = refresh().catch(function (error) {
        cache = Object.assign({}, cache, { error: str(error && error.message || error, 400) || 'ERP 同步失败' });
      }).finally(function () { inFlight = null; });
    }
    const cfg = erp.status(data);
    return {
      ok: true,
      syncing: !!inFlight,
      updatedAt: cache.updatedAt,
      scanned: cache.scanned,
      list: cache.list,
      error: cache.error,
      refreshMs: REFRESH_MS,
      lookbackDays: LOOKBACK_DAYS,
      erpUrl: str(cfg && cfg.url, 300)
    };
  }

  return { read: read };
}

module.exports = { mount: mount, normalize: normalize, craftIds: craftIds, cupInfo: cupInfo, ORDER_STAGES: ORDER_STAGES, CRAFTS: CRAFTS };
