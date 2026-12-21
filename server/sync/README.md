# server/sync

## 职责

ERP 数据同步的唯一入口与调度器：服务端每 5 分钟串行跑一轮 CRM 客户/订单、业绩月缓存、纸库存组版工单，页面 `/sync/` 只展示状态并提供一个手动触发按钮。

## 包含

| 文件/子目录 | 说明 |
|---|---|
| `index.js` | 通用调度器 `create({ intervalMs, stateFile, tasks })`：单飞、串行、定时重排、状态落盘 |
| `public/index.html` | 同步中心页面（任务状态、三源状态卡、立即同步按钮） |
| `public/app.js` | 轮询 `GET /api/sync/status`、触发 `POST /api/sync/run`、进度与错误展示 |
| `public/style.css` | 页面样式 |

## 约定

- 任务只能由本调度器串行执行，模块本身不启动任何 timer；`server/server.js` 负责 `create()` 与 `start()`。
- 每个任务的 `run(ctx)` 收到 `{ trigger, force, startedAt }`：`force=true` 仅来自手动触发，允许跑全量校准；定时轮次只做增量。
- 任务返回 `{ skipped: true }` 表示本轮按策略跳过，不计为成功，也不更新最近成功时间。
- 状态写在 `DATA/sync/state.json`，重启后恢复上次结果，页面不会显示空白。
- `GET /api/sync/status`、`POST /api/sync/run` 需要 CRM 主管账号；POST 还要求同源 Origin + Referer，并做 15 秒限流。
- 数据源各自的幂等规则在各自模块里（`../crm/erp-sync.js`、`server.js` 的业绩缓存、`../stock/index.js`），本层不重复实现。

## 相关

- 挂载与任务注册：`../server.js`
- CRM 数据与增量：`../crm/`
- 纸库存扣纸与去重：`../stock/`
- 本地测试：`../../deploy/local/sync-center-test.js`
