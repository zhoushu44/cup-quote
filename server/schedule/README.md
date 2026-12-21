# server/schedule

## 职责

提供报价系统与印刷 ERP 之间的只读生产排单看板，将未完成订单按工艺和纸杯规格分组，并展示 ERP 版面图。

## 包含

| 文件 | 说明 |
|---|---|
| `index.js` | ERP 列表读取、订单状态过滤、工艺/规格归类、5 分钟共享缓存；导出 `mount` 和纯数据转换函数 |
| `public/index.html` | 排单页面结构与报价/ERP 流程说明 |
| `public/app.js` | 工艺筛选、搜索、订单卡片和版面图显示、5 分钟轮询 |
| `public/style.css` | 桌面与移动端排单布局 |

## 约定

- `GET /api/schedule` 为只读接口；可传 `refresh=1` 手工刷新缓存。
- 默认显示近 60 天、`orderStatus` 为 0–600 且未作废订单；设计、审核、组版、印刷及后道工序均可能出现，已入库/发货/完成单隐藏。每个规格组首屏显示 24 单，可按组继续加载。
- 工序以 `processInfo`、`mainOrderInfo` 为主，阶段状态补充当前工序；不要与工单 `status` 字段混为一谈。
- 版面图优先取 ERP 订单的 `proofImage`，随后尝试 `thumb` / `filePath` / `orderPath`；页面仅加载 ERP 配置域名及其子域的图片地址。
- 看板只展示和筛选；真实排机、工序修改、组版和下达要去 ERP 工作台完成。

## 相关

- 主服务接口与页面挂载：`../server.js`
- ERP 只读 API 客户端：`../erp.js`
- 报价页入口：`../../index.html`
- 工作台：`http://dhbz.chenhukeji.cn/worder/workmanager`
