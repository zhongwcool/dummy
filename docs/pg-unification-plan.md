# Phase 2 轻量演进方案：仅统一数据库（Express + 全量 PostgreSQL）

> **文档定位**：本文档是 `dummy` 项目在完成 Phase 1（Better Auth + PostgreSQL 17 认证升级与 Docker Compose 3 容器化）后的
> **高性价比单库统一实现方案**。
> 与旧方案 [nextjs-migration-plan.md](nextjs-migration-plan.md)（全栈迁移至 React + Next.js + Drizzle）不同，本方案**完整保留现有
> Express 4 后端、原生前端页面与 3 容器 Docker 拓扑**，仅将剩余 9 张 SQLite 业务与元数据表平滑迁入现有 PostgreSQL
> 17，用最小改造成本彻底消除双库割裂。

---

## 1. 背景、设计目标与同 Next.js 全栈方案的对比

### 1.1 当前架构基线与痛点

| 层级               | 当前实现（Phase 1）                                                                                                 | 现存痛点                                                                                                                      |
|:-------------------|:--------------------------------------------------------------------------------------------------------------------|:------------------------------------------------------------------------------------------------------------------------------|
| **认证与多端会话** | Better Auth `1.7.x` + `@better-auth/passkey` + PostgreSQL 17（`lib/auth.js`、`utils/usersDb.js`）                   | 已就绪：维护 `"user"`、`"session"`、`"account"`、`"passkey"`、`"deviceCode"`、`"jwks"`、`"verification"` 与 `"auth_app_meta"` |
| **业务与统计数据** | `node:sqlite`（`data/app.db`），通过 `utils/db.js`、`utils/appsDb.js`、`utils/statsDb.js`、`utils/mdDb.js` 同步读写 | 存在 **PG + SQLite 双库备份割裂**、SQLite 全局单写锁限制并发统计上报、无法与 PG `"user"` 表直接做 SQL `JOIN`                  |
| **前端与媒体托管** | `public/*.html` + `public/css/admin.css` + `multer`（100MB APK / 图床 / MD 床）+ `utils/ipHttps.js`                 | 已高度打磨且稳定运行，当前无需推倒重写                                                                                        |
| **容器部署**       | `docker-compose.yml`（`dummy-pg` + `dummy-app` + `dummy-nginx`）                                                    | 轻量稳定，阿里云 2C2G 实例无构建与内存压力                                                                                    |

### 1.2 核心设计目标（四个「零」）

1. **0 前端重写**：`public/*.html`、`public/css/admin.css`、`public/js/*.js` 一行不改；所有对外 REST API 路径、入参、HTTP 状态码与
   JSON 响应字段名/类型 100% 保持原样。
2. **0 新增 npm 依赖**：不引入 Prisma / Drizzle 等重型 ORM 与额外构建管线，直接复用已安装的 `pg@^8.23.1`
   与 [lib/auth.js](../lib/auth.js) 现有的 `getAuthPool()` 连接池，与 [utils/usersDb.js](../utils/usersDb.js) 的原生参数化
   SQL 风格完全一致。
3. **0 服务器额外资源负担**：无 `next build` 编译峰值，保持原有 `node:22-alpine` 极速构建与极低运行时内存，2C2G
   云服务器可安心长期运行。
4. **100% 客户端与大文件链路零变动**：`routes/update.js`（100MB APK 上传与解析）、`routes/imageBed.js`、`routes/mdBed.js`、
   `utils/ipHttps.js`（公网 IP HTTPS 证书自动续签）以及 Android / iOS / Windows / macOS 客户端接口契约全部原样保留。

### 1.3 与旧方案（[nextjs-migration-plan.md](nextjs-migration-plan.md)）的对比与兼容性

| 对比维度             | 本方案（Express + 全量 PG）                               | 旧方案（[nextjs-migration-plan.md](nextjs-migration-plan.md)）                   |
|:---------------------|:----------------------------------------------------------|:---------------------------------------------------------------------------------|
| **代码改动比例**     | 仅改动后端数据访问层与 3 个业务路由（约 15%~20% 工作量）  | 重写前端与后端大部分代码（约 75%~80% 工作量）                                    |
| **新增依赖与构建**   | 0 新增 npm 包，无新增前端构建步骤                         | 引入 Next.js / React / Tailwind / Drizzle / TS 编译链路                          |
| **2C2G 云主机压力**  | 极低（维持现状）                                          | 较高（`next build` 峰值约 1.5GB~2GB 内存）                                       |
| **数据模型前向兼容** | **100% 兼容**：业务表名、列名、主键与索引与旧方案完全对齐 | 未来若决定引入 Next.js / Drizzle，可直接复用本方案建好的 PG 表，无需二次搬迁数据 |

---

## 2. 目标架构拓扑与涉及模块全览

### 2.1 收敛后的单库三容器架构

```mermaid
flowchart LR
    Client["Web / App / Desktop 客户端"] --> Nginx["dummy-nginx (:80 / :443)"]

    Nginx -- "静态下载站与证书挑战" --> StaticHtml["deploy/nginx/html"]
    Nginx -- "页面与 /api/* 反代" --> ExpressApp["dummy-app (Express :5000)"]

    ExpressApp -- "认证 7 表 + 业务 9 表 (共享 pg.Pool)" --> PG["dummy-pg (PostgreSQL 17 全量单库)"]
    ExpressApp -- "APK / 素材 / 图片 / MD 落盘" --> Media["public/{files,app-assets,images,markdowns}"]
    ExpressApp -. "仅首次升级只读迁移 (可选)" .-> LegacyDb["data/app.db (只读冷备)"]
    ExpressApp -. "定时续签证书" .-> Certs["deploy/nginx/certs 与 conf/ssl"]
    Nginx -. "30s 检测热重载" .-> Certs
```

### 2.2 全仓受影响文件精确清单

基于当前代码审计，所有文件的处理边界明确如下：

#### 1. 无需改动（保持原样）

- **认证与账号路由**：`routes/account.js`、`routes/users.js`、`utils/usersDb.js`、`middleware/*`、`utils/roles.js`
- **纯文件系统路由**：`routes/imageBed.js`（仅扫描 `public/images`，不访问 SQLite）
- **全部前端资源**：`public/*`、`src/client/auth-client.mjs`
- **基础设施与证书模块**：`utils/ipHttps.js`、`scripts/setup-ip-https.js`、`deploy/nginx/*`、`Dockerfile`、
  `docker-compose.yml`（注：`./data:/app/data` 挂载保留用于存量自动迁移读取）

#### 2. 新增文件（3 个）

| 文件路径                          | 职责说明                                                                                                                                                                                    |
|:----------------------------------|:--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `utils/legacySqlite.js`           | 按需懒加载 `node:sqlite`（仅当 `DATA_DIR` 下存在 `app.db` / `stats.db` 时才 `require('node:sqlite')`），集中提供旧版 SQLite 与 `users.json` / `appVersions.json` 的只读提取和内存预清洗能力 |
| `scripts/migrate-sqlite-to-pg.js` | 独立 CLI 迁移与对账工具，支持 `--dry-run`（预演）、`--verify`（逐表核验行数与聚合和）、`--force`（维护窗口强制幂等补齐）；在 `package.json` 新增 `db:migrate` 与 `db:verify` 脚本           |
| `tests/pg-business.test.js`       | 使用独立 PostgreSQL `TEST_SCHEMA`（同 `tests/auth.test.js` 隔离模式），覆盖旧 `app.db` 自动迁移、应用版本 CRUD、客户端统计与并发锁、MD 元信息回归测试                                       |

#### 3. 改造文件（9 处）

| 文件路径                                                 | 改造内容摘要                                                                                                                                                            |
|:---------------------------------------------------------|:------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `lib/auth.js`                                            | 共享连接池上限支持 `PG_POOL_MAX`（默认 `20`）；将 `readLegacySqliteUsers()`（第 166 行）改为调用 `utils/legacySqlite.js`，彻底解除对同步 `utils/db.js` 的依赖           |
| `utils/db.js`                                            | 从 `node:sqlite` 重写为 PostgreSQL 业务底座：复用 `getAuthPool()`，提供 `query()`、`withTransaction(fn)`、`initBusinessDb()`（幂等建表 + 首次自动触发存量业务数据迁移） |
| `utils/appsDb.js`                                        | 全部导出函数改为 `async`，底层切换为 PG 参数化查询（保持返回 JSON 结构 100% 不变）                                                                                      |
| `utils/mdDb.js`                                          | 全部导出函数改为 `async`，底层切换为 PG 参数化查询                                                                                                                      |
| `utils/statsDb.js`                                       | 全部导出函数改为 `async`，替换 SQLite 专有方言，并在 `upsertReport` 事务内引入 `pg_advisory_xact_lock` 防并发冲突                                                       |
| `routes/update.js`、`routes/mdBed.js`、`routes/stats.js` | 对应路由处理器及 `multer` 回调升级为 `async` 并补齐 `await`，保留原有 `try / catch` 错误响应格式                                                                        |
| `utils/updateAppVersion.js`                              | CLI 脚本改造为 `async function main()`，完成后显式 `await closeAuthPool()` 保证进程干净退出                                                                             |
| `app.js`                                                 | `startServer()` 在 `await initAuth()` 后增加 `await initBusinessDb()`；`scheduleStatsMaintenance()` 内改为异步 `await statsDb.runMaintenance()`                         |
| `docs/storage.md`、`docs/development.md`、`README.md`    | 更新存储架构说明与单库备份文档                                                                                                                                          |

---

## 3. PostgreSQL 业务表 DDL 设计（9 张业务与元数据表）

以下 9 张表与 Better Auth 现有的 7 张认证表及 `"auth_app_meta"` 共存于同一 PostgreSQL 数据库中。**所有 DDL 严格幂等（
`IF NOT EXISTS`），严禁修改、清空或删除任何 Better Auth 表**。

```sql
-- 1. 应用商店：应用主表
CREATE TABLE IF NOT EXISTS apps (
    app_id TEXT PRIMARY KEY,
    app_name TEXT,
    logo TEXT NOT NULL DEFAULT '',
    banner TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. 应用商店：版本发布表
CREATE TABLE IF NOT EXISTS app_versions (
    app_id TEXT NOT NULL,
    version_code INTEGER NOT NULL,
    version_name TEXT NOT NULL,
    update_description TEXT NOT NULL DEFAULT '',
    download_url TEXT NOT NULL DEFAULT '',
    force_update BOOLEAN NOT NULL DEFAULT FALSE,
    file_size BIGINT,
    md5 TEXT,
    upload_date TEXT, -- 保持 YYYY-MM-DD 格式，100% 兼容现有客户端
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (app_id, version_code)
);

-- 3. 客户端统计：独立产品档案表（与商店 apps 隔离）
CREATE TABLE IF NOT EXISTS products (
    app_id TEXT PRIMARY KEY,
    app_name TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. 客户端统计：设备明细表
CREATE TABLE IF NOT EXISTS devices (
    app_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    account TEXT,
    version_name TEXT,
    version_code INTEGER,
    os_version TEXT,
    device_model TEXT,
    arch TEXT,
    locale TEXT,
    channel TEXT,
    ip TEXT,
    first_seen TIMESTAMPTZ NOT NULL,
    last_seen TIMESTAMPTZ NOT NULL,
    report_count INTEGER NOT NULL DEFAULT 1,
    counted_date TEXT, -- YYYY-MM-DD（Asia/Shanghai 本地日期）
    PRIMARY KEY (app_id, device_id)
);

CREATE INDEX IF NOT EXISTS idx_devices_seen
    ON devices (app_id, last_seen);

CREATE INDEX IF NOT EXISTS idx_devices_account
    ON devices (app_id, account);

-- 核心约束：同一产品下非空账号去空格后全局唯一，与原 utils/statsDb.js 逻辑严格对齐
CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_account_unique
    ON devices (app_id, BTRIM(account))
    WHERE account IS NOT NULL AND BTRIM(account) <> '';

-- 5. 客户端统计：按天/平台/版本汇总表
CREATE TABLE IF NOT EXISTS daily_stats (
    app_id TEXT NOT NULL,
    date TEXT NOT NULL, -- YYYY-MM-DD
    platform TEXT NOT NULL,
    version_name TEXT NOT NULL,
    active_devices INTEGER NOT NULL,
    launches INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (app_id, date, platform, version_name)
);

-- 6. 客户端统计：单设备每日启动次数表
CREATE TABLE IF NOT EXISTS device_daily (
    app_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    date TEXT NOT NULL, -- YYYY-MM-DD
    launches INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (app_id, device_id, date)
);

CREATE INDEX IF NOT EXISTS idx_device_daily_date
    ON device_daily (app_id, date);

-- 7. 客户端统计：排除名单表（按产品隔离的 IP / 账号排除）
CREATE TABLE IF NOT EXISTS stats_exclusions (
    app_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    value TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (app_id, kind, value)
);

-- 8. Markdown 文档床元信息表
CREATE TABLE IF NOT EXISTS md_files (
    filename TEXT PRIMARY KEY,
    original_name TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    size BIGINT NOT NULL DEFAULT 0,
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. 业务状态元数据表（承接 last_rollup_date、stats_products_split、sqlite_business_migrated）
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT
);
```

---

## 4. SQLite → PostgreSQL 7 大关键语法与行为差异对照（必防踩坑清单）

本节汇总针对本项目源码逐行审计发现的全部潜在不兼容点，实施时必须逐条遵守以确保零回归 Bug：

### 坑 1：未加双引号的驼峰列别名被 PostgreSQL 自动折叠为全小写

- **现状问题**：`utils/statsDb.js` 大量使用了不带引号的驼峰别名，如
  `SELECT device_id AS deviceId, counted_date AS countedDate, first_seen AS firstSeen, ... AS excludedByIp`。SQLite
  保留原始大小写（`row.deviceId`），但 PostgreSQL 会把未加引号的别名全部转为小写（`row.deviceid`、`row.excludedbyip`
  ），导致接口返回字段静默变成 `undefined`。
- **强制规范**：所有驼峰别名在 SQL 中**必须使用双引号**，例如 `AS "deviceId"`、`AS "countedDate"`、`AS "firstSeen"`、
  `AS "reportCount"`、`AS "versionName"`、`AS "excludedByIp"`、`AS "excludedByAccount"`。

### 坑 2：`pg` 驱动将 `COUNT(*)` / `SUM(...)` / `BIGINT` 默认返回为 JavaScript `string`

- **现状问题**：`node:sqlite` 直接返回 JS `number`；而 `node-postgres` 为防止 64 位整数精度丢失，会将 `COUNT(*)`、
  `SUM(integer)` 以及 `BIGINT` 列（`app_versions.file_size`、`md_files.size`）默认序列化为字符串（例如 `"12"`）。若直接透传给前端，
  `public/admin-stats.html` 中的数值累加会变成字符串拼接（`"0" + "5" === "05"`）。
- **强制规范**：
    - 32 位安全计数器在 SQL 中显式强转：`COUNT(*)::int`、`COALESCE(SUM(dd.launches), 0)::int`、
      `SUM(CASE ... THEN 1 ELSE 0 END)::int`。
    - 文件大小等 `BIGINT` 列在 JS 行映射函数中显式转换为数字：`row.file_size != null ? Number(row.file_size) : null`、
      `Number(row.size) || 0`。

### 坑 3：SQLite 专有 SQL 方言替换对照表

| SQLite 原写法（及源码位置）                                                  | PostgreSQL 标准替换写法                                                                                           |
|:-----------------------------------------------------------------------------|:------------------------------------------------------------------------------------------------------------------|
| 位置占位符 `?`                                                               | 编号占位符 `$1, $2, ...`（动态 `WHERE` 拼接建议封装 `addParam(val)` 自动返回 `$\{params.length\}`，防止手数错位） |
| `IFNULL(expr, '')`（`utils/statsDb.js` 出现 7 处）                           | `COALESCE(expr, '')`                                                                                              |
| `GROUP_CONCAT(DISTINCT d.platform)`（`utils/statsDb.js` `listProducts`）     | `STRING_AGG(DISTINCT d.platform, ',')`                                                                            |
| `substr(ip, instr(lower(ip), '::ffff:') + 7)`（`utils/statsDb.js` 第 76 行） | `REGEXP_REPLACE(ip, '^.*::ffff:', '', 'i')`                                                                       |
| `info.changes`（受影响行数）                                                 | `result.rowCount`                                                                                                 |
| `force_update` 写入 `1` / `0`                                                | 写入真实布尔值 `Boolean(...)`（`TRUE` / `FALSE`）                                                                 |

### 坑 4：高并发统计上报下的并发写冲突（替代 SQLite `BEGIN IMMEDIATE`）

- **现状问题**：SQLite 依赖 `BEGIN IMMEDIATE` 文件级全局写锁串行化 `upsertReport`；PostgreSQL 默认 `READ COMMITTED`
  隔离级别下，同一设备或同一账号若并发到达两条上报（如冷启动 + 心跳同时触发），可能在并发 `INSERT` 时触发
  `(app_id, device_id)` 主键冲突或 `idx_devices_account_unique` 唯一索引冲突（错误码 `23505`）。
- **解决方案**：在 `upsertReport` 的 `withTransaction` 事务开头，对 `(app_id, lockKey)` 获取**事务级咨询锁**（事务 `COMMIT`
  或 `ROLLBACK` 时自动释放，无死锁残留风险）：
  ```js
  const normalizedAccount = loggedIn ? String(payload.account).trim() : '';
  const lockKey = normalizedAccount ? `acc:${normalizedAccount}` : `dev:${deviceId}`;
  await client.query(
      'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
      [appId, lockKey]
  );
  ```
    - 同一产品下同一账号/设备串行执行，彻底杜绝 `23505` 并发冲突；
    - 不同设备或不同产品之间 100% 无锁并行，写入吞吐量大幅超越 SQLite。
    - 若账号登录态发生切换（同时涉及 `account` 对应的旧行与当前 `deviceId` 对应的匿名行），可按字典序对两个 key
      顺序加锁，避免交叉死锁。

### 坑 5：时间戳类型与本地日期口径一致

- `TIMESTAMPTZ` 列（`created_at`、`first_seen`、`last_seen`、`uploaded_at`）被 `pg` 驱动读取为 JS `Date` 对象；所有行映射函数统一调用
  `toIsoString(val)`（`val instanceof Date ? val.toISOString() : val`），确保接口输出与原 ISO-8601 字符串格式逐字符一致。
- `date`、`counted_date`、`upload_date` 继续保持 `TEXT` 类型的 `YYYY-MM-DD` 本地日期字符串，与容器环境变量
  `TZ=Asia/Shanghai` 保持一致。

### 坑 6：Express 4.x 异步路由与 `multer` 回调异常捕获

- Express `4.21.2` 不会自动捕获 `async (req, res)` 中未处理的 Promise rejection；改造 `routes/stats.js`、
  `routes/update.js`、`routes/mdBed.js` 时：
    - 每个路由改为 `async (req, res) => { try { ... await ... } catch (error) { ... } }`；
    - 对嵌套在 `multer` 回调中的逻辑（如 `routes/update.js` 的
      `assetUpload.single('image')(req, res, async (err) => { ... })` 和 `routes/mdBed.js` 的
      `upload.single('file')(req, res, async (err) => { ... })`），必须给回调函数加上 `async` 并确保全部 `await` 位于
      `try / catch` 内部，避免未捕获拒绝导致进程告警。

### 坑 7：解除 `lib/auth.js` 与 `utils/db.js` 的循环依赖并固定启动顺序

- 原 `lib/auth.js` 第 168 行通过 `require('../utils/db').getDb()` 读取旧 SQLite `users` 表。
- 改造后由独立的 `utils/legacySqlite.js` 提供只读读取接口，`lib/auth.js` 与 `utils/db.js` 均不再互相等待 SQLite 初始化。
- `app.js` 中 `startServer()` 启动顺序清晰确定：
    1. `await initAuth()`（初始化共享 `pg.Pool`、同步 Better Auth 7 表、迁移旧 SQLite `users`）
    2. `await initBusinessDb()`（复用共享 `pg.Pool`、幂等建 9 张业务表、一次性迁移旧 SQLite 业务数据）
    3. `app.listen(...)` 并启动每小时 `statsDb.runMaintenance()` 与 `ipHttps.renewIfNeeded()`。

---

## 5. 数据访问层核心实现设计示例

### 5.1 统一 PostgreSQL 底座：`utils/db.js`

```js
const {getAuthPool} = require('../lib/auth');
const {migrateLegacySqliteBusinessData} = require('./legacySqlite');

let initPromise = null;

function getPool() {
    return getAuthPool();
}

function query(text, params = []) {
    return getPool().query(text, params);
}

async function withTransaction(fn) {
    const client = await getPool().connect();
    try {
        await client.query('BEGIN');
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

async function initBusinessDb() {
    if (initPromise) {
        return initPromise;
    }
    initPromise = (async () => {
        const pool = getPool();
        await pool.query(BUSINESS_SCHEMA_DDL); // 第 3 章完整幂等 DDL
        await migrateLegacySqliteBusinessData(pool);
    })();
    try {
        await initPromise;
    } catch (error) {
        initPromise = null;
        throw error;
    }
}

function resetBusinessDbForTests() {
    initPromise = null;
}

module.exports = {
    getPool,
    query,
    withTransaction,
    initBusinessDb,
    resetBusinessDbForTests,
    nowIso,
    todayDate,
    toIsoString
};
```

### 5.2 统计查询改造关键示例：`utils/statsDb.js`

#### 示例 A：`listProducts()`（展示 `STRING_AGG`、`::int` 与双引号驼峰别名）

```js
async function listProducts() {
    const today = localDate();
    const sinceToday = startOfLocalDayIso(today);
    const {rows} = await query(`
        SELECT
            p.app_id AS "appId",
            COALESCE(NULLIF(p.app_name, ''), p.app_id) AS "appName",
            p.created_at AS "createdAt",
            COUNT(d.device_id)::int AS "deviceCount",
            COALESCE(SUM(CASE WHEN d.last_seen >= $1 AND ${countedDeviceSql('d')} THEN 1 ELSE 0 END), 0)::int AS "active1d",
            COALESCE((
                SELECT SUM(dd.launches)::int
                FROM device_daily dd
                INNER JOIN devices dx ON dx.app_id = dd.app_id AND dx.device_id = dd.device_id
                WHERE dd.app_id = p.app_id AND dd.date = $2
                  AND ${countedDeviceSql('dx')}
            ), 0)::int AS "launches1d",
            STRING_AGG(DISTINCT d.platform, ',') AS "platforms"
        FROM products p
        LEFT JOIN devices d ON d.app_id = p.app_id
        GROUP BY p.app_id
        ORDER BY "active1d" DESC, "deviceCount" DESC, p.app_id ASC
    `, [sinceToday, today]);

    return rows.map((row) => ({
        appId: row.appId,
        appName: row.appName,
        createdAt: toIsoString(row.createdAt),
        deviceCount: row.deviceCount || 0,
        active1d: row.active1d || 0,
        launches1d: row.launches1d || 0,
        platforms: row.platforms ? row.platforms.split(',').filter(Boolean) : []
    }));
}
```

#### 示例 B：`upsertReport(payload)` 事务与防并发锁骨架

```js
async function upsertReport(payload) {
    const now = nowIso();
    const today = localDate();
    const appId = payload.appId;
    const deviceId = payload.deviceId;
    const platform = payload.platform;
    const appName = (hasField(payload, 'appName') && payload.appName) ? payload.appName : appNameFromId(appId);
    const normalizedAccount = hasField(payload, 'account') && payload.account != null
        ? String(payload.account).trim()
        : '';
    const loggedIn = normalizedAccount !== '';
    const launch = isLaunchEvent(payload);
    const launchInc = launch ? 1 : 0;

    await withTransaction(async (client) => {
        // 按固定顺序申请事务级咨询锁，避免同设备/同账号并发冲突及交叉死锁
        const lockKeys = Array.from(new Set([
            `dev:${deviceId}`,
            ...(loggedIn ? [`acc:${normalizedAccount}`] : [])
        ])).sort();
        for (const key of lockKeys) {
            await client.query(
                'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
                [appId, key]
            );
        }

        await client.query(
            `INSERT INTO products (app_id, app_name, created_at)
             VALUES ($1, $2, $3)
             ON CONFLICT (app_id) DO NOTHING`,
            [appId, appName, now]
        );

        // 其余查询、账号去重合并（mergeDeviceDaily）、更新 devices、累加 device_daily 与 daily_stats
        // 逻辑与原 utils/statsDb.js 保持 100% 一致，全部使用 client.query(...) + $1..$N 参数化占位符
    });
}
```

### 5.3 命令行工具异步化：`utils/updateAppVersion.js`

```js
require('dotenv').config();
const appsDb = require('./appsDb');
const {initBusinessDb} = require('./db');
const {closeAuthPool} = require('../lib/auth');

async function main() {
    await initBusinessDb();
    const currentLatest = await appsDb.getLatestVersion(packageName);
    if (currentLatest && versionCode <= currentLatest.versionCode) {
        console.error(`错误: 新版本号(${versionCode})必须大于当前版本号(${currentLatest.versionCode})`);
        process.exitCode = 1;
        return;
    }
    await appsDb.upsertVersion({ /* ... */ });
    console.log('成功更新版本信息');
}

main()
    .catch((error) => {
        console.error('保存版本数据失败:', error);
        process.exitCode = 1;
    })
    .finally(() => closeAuthPool());
```

---

## 6. 存量数据「零停机 / 零丢失」迁移方案（自动启动迁移 + 独立 CLI 双保险）

延续项目原有的「首次启动自动平滑升级，同时提供独立校验工具」体验：

### 6.1 自动启动幂等迁移（`utils/legacySqlite.js`）

当 `initBusinessDb()` 执行时，自动运行以下流程：

1. **检查迁移标记**：查询 PostgreSQL `meta` 表中是否存在 `key = 'sqlite_business_migrated'`。若已存在，直接跳过（耗时
   `< 1ms`，且完全不加载 `node:sqlite`）。
2. **定位遗留数据源**（受 `DATA_DIR` 环境变量控制，默认 `./data`）：
    - 优先检测 `data/app.db`；若不存在则检测早期 `data/stats.db`（执行只读提取前，若存在 `-wal` 文件先做
      `PRAGMA wal_checkpoint(TRUNCATE)` 确保读取到最新数据）；
    - 若连 SQLite 文件都不存在但存在早期 `data/appVersions.json`，同样支持直接解析并导入 PG `apps` / `app_versions`。
    - 若没有任何遗留文件（全新部署），直接写入 `meta('sqlite_business_migrated', 'fresh:' + nowIso)` 并返回。
3. **只读提取与内存预清洗**：
    - 一次性将 SQLite 中存在的业务表数据读入内存，随即关闭 SQLite 句柄。
    - **兼容中间版本拆分**：若原库 `meta` 中无 `stats_products_split` 标记，在内存中自动将有统计数据的 `apps` 补齐至
      `products`，并将无任何 `app_versions` 的孤立行从待导入 `apps` 剔除。
    - **IPv4 映射前缀清理**：将 `devices.ip` 中的 `::ffff:` 前缀规范化为纯 IPv4。
    - **账号重复行合并**：按 `(app_id, TRIM(account))` 分组，完全复刻原 `dedupeDuplicateAccounts()` 规则（保留 `last_seen`
      最新行的 `device_id`，`first_seen` 取最早，`report_count` 求和，并将被合并设备的 `device_daily.launches` 累加到保留设备上），保证
      100% 满足 PG 的 `idx_devices_account_unique` 唯一约束。
4. **单事务分批幂等写入 + 自动对账**：
    - 在单个 PostgreSQL 事务（`BEGIN ... COMMIT`）内按顺序分批（每批 500 行）执行
      `INSERT ... ON CONFLICT DO UPDATE / DO NOTHING`：
      `apps` → `app_versions` → `products` → `devices` → `daily_stats` → `device_daily` → `stats_exclusions` →
      `md_files` → `meta`。
    - 写入完成后在事务内校验目标表行数及核心聚合和（`SUM(devices.report_count)`、`SUM(daily_stats.active_devices)`、
      `SUM(daily_stats.launches)`、`SUM(device_daily.launches)`），全部达标后写入
      `meta('sqlite_business_migrated', nowIso)` 并提交事务。
5. **只读留底不删文件**：迁移完成后**绝不删除或改名**宿主机原有的 `data/app.db`，将其作为只读冷备保留在磁盘；仅在启动日志中打印迁移统计与可归档提示。

### 6.2 独立 CLI 迁移与核验脚本（`scripts/migrate-sqlite-to-pg.js`）

提供运维级精细控制（在 `package.json` 注册 `npm run db:migrate` 与 `npm run db:verify`）：

| 命令参数                                         | 行为说明                                                                                                 |
|:-------------------------------------------------|:---------------------------------------------------------------------------------------------------------|
| `node scripts/migrate-sqlite-to-pg.js --dry-run` | 仅只读扫描 `data/app.db`，打印各表行数、将触发的重复账号合并明细、待清理 IP 数量，**不修改 PG**          |
| `node scripts/migrate-sqlite-to-pg.js`           | 执行常规幂等迁移（若已迁移则跳过并提示）                                                                 |
| `node scripts/migrate-sqlite-to-pg.js --force`   | 忽略 `sqlite_business_migrated` 标记，在停写维护窗口重新执行全表幂等 `UPSERT` 同步增量                   |
| `node scripts/migrate-sqlite-to-pg.js --verify`  | 逐表对比 `data/app.db`（清洗后基准）与 PostgreSQL 的行数和指标总和，输出对账矩阵；任意偏差返回非零退出码 |

---

## 7. 解锁的新增能力（统一 PostgreSQL 后的直接红利）

在保持现有全部 API 契约不变的基础上，单库收敛后即刻解锁以下生产级能力：

1. **单一备份与灾难恢复链路**：
    - 现有的 [deploy/backup-pg.ps1](../deploy/backup-pg.ps1)（`pg_dump -Fc`）无需任何改动，**单条命令即可原子备份全站 100%
      结构化数据**（账号、多端会话、Passkey、设备码、应用版本、客户端统计、排除名单、Markdown 元信息）。
    - 彻底告别过去必须分别执行 `pg_dump` 与 `sqlite3 data/app.db ".backup"` 且两边时间点无法对齐的双轨备份。
2. **认证用户与客户端设备统计原生跨表 `JOIN`**：
    - 后续若需在统计后台查看设备对应的真实注册用户状态（角色、是否封禁、当前在线会话数），只需在单一数据库内执行轻量左连接：
      ```sql
      SELECT d.device_id, d.platform, d.account, u."role", u."banned"
      FROM devices d
      LEFT JOIN "user" u
        ON LOWER(u."username") = LOWER(BTRIM(d.account))
        OR LOWER(u."email") = LOWER(BTRIM(d.account))
      WHERE d.app_id = $1
      ORDER BY d.last_seen DESC
      LIMIT 20;
      ```
3. **更高并发与更低运维心智负担**：
    - 消除 Windows / Docker 挂载卷上 SQLite WAL 文件（`-wal` / `-shm`）偶发的跨文件系统锁异常与进程占用无法改名问题。

---

## 8. 分步实施清单与自动化验证方案

### 8.1 实施步骤（4 步完成）

| 阶段                                       | 核心任务                                                                                                                                                                              | 涉及文件                                                                                                 |
|:-------------------------------------------|:--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|:---------------------------------------------------------------------------------------------------------|
| **Step 1：数据底座与迁移层**               | 抽离 `utils/legacySqlite.js`；解耦 `lib/auth.js` 对旧 `utils/db.js` 的依赖；重写 `utils/db.js` 为 PG 底座并落地 9 张业务表 DDL 与启动自动迁移；编写 `scripts/migrate-sqlite-to-pg.js` | `utils/legacySqlite.js`、`lib/auth.js`、`utils/db.js`、`scripts/migrate-sqlite-to-pg.js`、`package.json` |
| **Step 2：业务数据访问层异步化**           | 将 `appsDb.js`、`mdDb.js`、`statsDb.js` 全面改造为 `async/await` + PG 参数化 SQL，逐项落实第 4 章 7 大防坑规范                                                                        | `utils/appsDb.js`、`utils/mdDb.js`、`utils/statsDb.js`                                                   |
| **Step 3：路由、入口与 CLI 接入**          | 为 `routes/update.js`、`routes/mdBed.js`、`routes/stats.js` 补齐 `async/await`；更新 `app.js` 启动与维护定时任务；更新 `utils/updateAppVersion.js`                                    | `routes/update.js`、`routes/mdBed.js`、`routes/stats.js`、`app.js`、`utils/updateAppVersion.js`          |
| **Step 4：自动化测试、容器联调与文档同步** | 新增 `tests/pg-business.test.js`；全套回归测试 + Docker 三容器联调；同步更新 `docs/storage.md`、`docs/development.md`、`README.md`                                                    | `tests/pg-business.test.js`、`docs/storage.md`、`docs/development.md`、`README.md`                       |

### 8.2 自动化验证标准

全部 4 项验证必须 100% 通过方可认为改造完成：

1. **多端认证与旧用户迁移回归**：
   ```powershell
   npm test
   ```
    - 通过标准：`tests/auth.test.js` 全部 6 项用例通过（验证旧 `data/app.db` `users` 迁移、Cookie/Bearer/Device
      Code/Passkey、RBAC 与 CSRF）。
2. **新增 PG 业务层与存量迁移测试**：
   ```powershell
   node --test --test-force-exit tests/pg-business.test.js
   ```
    - 必测用例：
        - 预置包含全部 8 张业务表、重复 `(app_id, account)`、带 `::ffff:` IP、整数 `force_update=1` 的临时 `data/app.db`，启动
          `initBusinessDb()` 后验证全表自动迁入 PG 且聚合和一致，二次启动跳过不重复写；
        - 应用商店 `listApps` / `getApp` / `upsertVersion` / `setAsset` / `deleteVersion`（删空最后一个版本时同步删除
          `apps` 并返回待清理素材）；
        - 客户端统计 `upsertReport`（冷启动与心跳区分、同账号换设备合并 `device_daily`、**`Promise.all` 并发 20 路上报验证
          `pg_advisory_xact_lock` 零 `23505` 错误**）、`getSummary` / `listDevices` / `getTrend`（验证所有数值字段类型为 JS
          `number` 且驼峰字段无 `undefined`）、IP/账号排除与 `runMaintenance`；
        - Markdown 元信息 `upsertFile` / `getFile` / `getAllFiles` / `deleteFile`。
3. **IP HTTPS 模块回归**：
   ```powershell
   npm run test:https
   ```
    - 通过标准：`tests/ip-https.test.js` 4/4 通过。
4. **Docker 三容器全栈联调**：
   ```powershell
   docker compose up -d --build
   docker exec dummy-app node scripts/migrate-sqlite-to-pg.js --verify
   .\deploy\backup-pg.ps1
   ```
    - 通过标准：3 个容器均为 `Up (healthy)`，`--verify` 退出码 `0`，且浏览器打开 `/apps`、`/admin/apps`、`/admin/stats`、
      `/admin/md`、`/account` 全部正常无控制台报错。

---

## 9. 生产上线切换步骤与 30 秒秒级回滚预案

### 9.1 阿里云 Docker Compose 生产升级步骤

1. **升级前双备份（约 10 秒）**：
   ```bash
   # 1) 备份现有 PostgreSQL 认证库
   docker exec dummy-pg pg_dump -U dummy -Fc -f /tmp/pre_unify.dump dummy
   docker cp dummy-pg:/tmp/pre_unify.dump ./backups/pre_unify_$(date +%Y%m%d_%H%M%S).dump
   docker exec dummy-pg rm -f /tmp/pre_unify.dump

   # 2) 冷备一份 SQLite 文件（停服前也可直接 cp，或用 sqlite3 .backup）
   cp -a ./data/app.db ./backups/app.db.pre_unify.$(date +%Y%m%d_%H%M%S)
   ```
2. **拉取新代码并重建应用容器**（PG 容器 `dummy-pg` 与 Nginx 容器 `dummy-nginx` 数据卷保持不变）：
   ```bash
   docker compose up -d --build app
   ```
3. **核验自动迁移日志与数据对账**：
   ```bash
   docker logs --tail 80 dummy-app
   docker exec dummy-app node scripts/migrate-sqlite-to-pg.js --verify
   ```
4. **线上冒烟检查**：验证 `/apps`、`/api/update/apps`、`/admin/stats` 趋势图、`/md` 列表与新上传一条测试记录均正常。
5. **后续归档（观察稳定 3~7 天后）**：确认一切正常后，可将宿主机 `./data/app.db` 移至 `./backups/` 归档，后续运维仅需定期执行
   PG 备份。

### 9.2 30 秒无损回滚预案

由于本方案具备以下安全保障：

- 迁移全程对 `data/app.db` **只读不删不改**；
- 仅在 PostgreSQL 中**新增** 9 张业务表，绝不改动 Better Auth 的 7 张认证表结构与数据；

若上线后发现任何未预期异常，只需切回上一个 Git 版本并重建 `app` 容器即可在 30 秒内恢复到双库旧版，已登录用户的 Web
Cookie / App Token / Passkey 全程不受影响：

```bash
git checkout <previous-commit>
docker compose up -d --build app
```
