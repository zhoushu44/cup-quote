# server/stock

## 职责

纸张库存与出入库流水模块，按张维护库存；页面由主服务挂载在 `/stock/`，接口挂载在 `/api/stock/*`。

## 包含

| 文件/子目录 | 说明 |
|---|---|
| `index.js` | 库存服务端逻辑、入库/调整/扣纸、ERP 工单扣纸任务（由统一同步中心调用） |
| `public/index.html` | 库存、流水及入库弹窗 |
| `public/app.js` | 页面交互、可输入联想选择和 API 调用 |
| `public/style.css` | 页面样式 |

## 约定

- 库存行以 `材质代码|克重|长|宽` 为唯一 key；库存单位为张。
- 库存、流水、已扣单号三张表存在 `DATA/stock/state.json`，一次 `rename` 原子提交；写失败整份不生效，下一轮重试不会重复扣纸。首次启动会自动从旧版 `inventory.json` / `movements.json` / `done.json` 迁移。
- 数据文件损坏时直接报错，不会静默当成空库存继续扣纸。
- `POST /api/stock/add` 只接受正整数张数，增加库存并写入 `kind: in` 的流水。
- 手动入库的材质/尺寸/克重可选基础纸张目录建议，也允许直接输入自定义值；尺寸支持 `850×530`、`850x530` 格式，服务端库存 key 按长边在前统一。
- 模块不再自带定时器；同步由 `/sync/` 每 5 分钟调用 `triggerSync(7)`，旧 `POST /api/stock/sync-erp` 已返回 410。
- 运行数据在服务端 `DATA/stock/`，不属于本目录源码。

## 相关

- 主服务注册与静态页面挂载：`../server.js`
- 统一同步调度器：`../sync/`
- 纸张基础目录：`../../assets/data.js`
