# 版本说明

## 当前版本

| 项目 | 值 |
|---|---|
| **版本号** | **1.9.0** |
| 发布日期 | 2026-12-21 |
| 状态 | 稳定版（Stable） |
| 镜像标签 | `local/paper-cup-quote:1.9.0-20261221` |
| 构建标识 | `app=1.9.0 commit=20261221-1527`（见 `/version.txt`） |
| 线上地址 | `http://45.205.27.41:6655` |

---

## 版本号规则

采用 `主版本.次版本.修订号` 格式（语义化版本）：

| 变化类型 | 版本号变化 | 举例 |
|---|---|---|
| **不兼容的改动** | 主版本 +1 | 数据结构重构，旧备份不兼容 → `2.0` |
| **新增功能** | 次版本 +1 | 加了新页面、新报表 → `1.1` |
| **问题修复** | 修订号 +1 | 修了计算错误、样式问题 → `1.0.1` |

**当前在 `1.9` 阶段**，后续新增功能会依次升位，修复类是 `1.9.1`、`1.9.2`。

---

## 如何发布新版本

**现在的实际做法：在服务器上本地构建 + 切镜像**（不走 Docker Hub）。

```bash
# 1) 把源码传到服务器（index.html / assets/ / server/ / Dockerfile）
#    建议放到独立目录做构建上下文，避免用 /opt/paper-cup-quote 下的旧文件
cd /opt/paper-cup-quote/build-<日期>
docker build -t local/paper-cup-quote:<版本号>-<日期> \
  --build-arg APP_VERSION=<版本号> --build-arg ASSET_V=<日期-时刻> .

# 2) 用 override 指向新镜像，重建容器（保留原有端口/挂载/只读根文件系统）
cd /opt/paper-cup-quote
printf 'services:\n  web:\n    image: local/paper-cup-quote:<版本号>-<日期>\n' > release-<名字>/override.yml
docker compose -f docker-compose.yml -f release-<名字>/override.yml up -d

# 3) 验证
curl -s http://127.0.0.1:6655/healthz
curl -s http://127.0.0.1:6655/version.txt
```

`ASSET_V` 会替换 `index.html` 里 `?v=__V__` 的占位符，页面资源地址一变，浏览器必定拉新文件。

**回滚**：把 override 指回上一个镜像 tag 再 `up -d` 即可，旧镜像别急着删（留最近 2~3 个）。

**同时更新两处文档**：

- `VERSION.md` 顶部的「当前版本」
- `CHANGELOG.md` 新增一条记录

### GitHub Actions（保留但当前未使用）

`.github/workflows/deploy.yml` 仍会在 push 到 `main` 时构建镜像并推 Docker Hub（标签 `1.2` + `latest`）。线上目前用的是服务器本地构建的 `local/paper-cup-quote:*`，不依赖 Docker Hub。

---

## 镜像标签对照

| 标签 | 含义 | 适用场景 |
|---|---|---|
| `local/paper-cup-quote:1.9.0-20261221` | 版本 + 构建日期 | **线上在用**，版本可追溯 |
| `local/paper-cup-quote:1.8.14-20261209` | 上一版，保留用于回滚 | 回滚目标 |
| `zhoushu1/paper-cup-quote:1.2` / `:latest` | Actions 推 Docker Hub 的旧标签 | 未使用，历史遗留 |

**建议**：重建容器时始终用带日期后缀的固定 tag，不要用 `latest`，否则重建可能意外升到新版本。

---

## 兼容性说明

### 数据兼容

数据存在浏览器 `localStorage`，key 为 `pc_simple_v3`。

| 场景 | 是否兼容 |
|---|---|
| 同一版本内更新 | ✅ 完全兼容 |
| `1.0` → `1.1` | ✅ 向前兼容，新字段自动补默认值 |
| `1.1` → `1.2` | ✅ 向前兼容，旧存档自动迁移成纸库 + 纸杯配置 |
| `1.6` → `1.8` | ✅ 向前兼容，key 仍是 `pc_simple_v3`；开票/运费/专色费、纸库存等新字段自动补默认值 |
| 跨主版本（如 `2.0`） | ⚠️ 可能不兼容，升级前请「导出备份」 |

**1.0 → 1.1 特别说明**：1.0 的旧 localStorage 存档打开后会自动补默认纸张参数，旧的手填梯度表不再使用，需要按新模型核对成本。

**1.1 → 1.2 特别说明**：旧存档的「结构 + 材质/克重」会自动迁移成纸杯表配置（旧结构只套用到当时的杯型，其它杯型用分组默认）；旧的「结构附加工费」已废弃，升级后自动清掉；**淋膜不再单独计成本**（买的是淋膜纸，PE 涂膜含在纸价里），旧的 PE 参数与淋膜选择不再参与计算。

**升级前务必备份**：成本 → 导出备份 → 保存 JSON 文件。

### 浏览器兼容

| 浏览器 | 最低版本 |
|---|---|
| Chrome | 88+ |
| Edge | 88+ |
| Firefox | 90+ |
| Safari | 14+ |

不支持 IE。

---

## 镜像信息

| 项目 | 值 |
|---|---|
| 基础镜像 | node:22-alpine |
| 镜像大小 | 约 170 MB |
| 支持架构 | linux/amd64（线上为 amd64） |
| 容器内端口 | 3000（宿主机映射 6655） |
| 运行用户 | `node`（uid 1000） |
| 根文件系统 | 只读（`read_only: true` + `tmpfs /tmp`） |
| 数据卷 | `/opt/paper-cup-quote/data` → `/data` |
| 时区 | Asia/Shanghai |
| 健康检查 | `GET /healthz` → `ok` |

---

## 技术栈版本

| 组件 | 版本 |
|---|---|
| 前端 | 原生 JavaScript（ES5+，无框架、无构建） |
| 运行时 | Node.js 22（`server/server.js`，只用内置模块） |
| 依赖 | **零 npm 依赖**（无 node_modules） |
| 容器 | Alpine Linux（node:22-alpine） |

**零运行时依赖**：不需要 npm install，镜像里只有源码 + Node 运行时。前端仍是静态页面，双击 `index.html` 也能离线打开。
