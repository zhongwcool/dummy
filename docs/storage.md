# 数据存储

账号、应用版本、客户端统计、课程、HTML 课件和 Markdown 元信息都在同一个 PostgreSQL 17 数据库里。APK、图片和 Markdown 正文仍在磁盘上。

- **PostgreSQL**（`DATABASE_URL`，连接池在 `lib/auth.js` 的 `getAuthPool()`，业务访问经 `utils/db.js`）：
    - 认证：Better Auth 维护 `"user"`、`"session"`、`"account"`、`"passkey"`、`"deviceCode"`、`"jwks"`、`"verification"`
      ，应用自有标记在 `auth_app_meta`。网页用 Cookie，手机 App 与电脑客户端用 Bearer Token，另有设备码登录和系统
      Passkey。接入方式见 [multi-client-auth.md](multi-client-auth.md)。
    - 业务表与认证表同库，见下表。
- **磁盘文件**：`public/files/`、`public/app-assets/`、`public/images/`、`public/markdowns/`。库里只存地址或元信息。

| 表                                                                       | 用途                                                              | 访问模块             |
|--------------------------------------------------------------------------|-------------------------------------------------------------------|----------------------|
| `apps`                                                                   | 应用商店中的应用（包名、显示名、logo / banner）                   | `utils/appsDb.js`    |
| `app_versions`                                                           | 每个应用的版本，`version_code` 最大者为最新版                     | `utils/appsDb.js`    |
| `products`                                                               | 客户端统计的产品档案，按上报的 appId 自动建档，与 `apps` 分开     | `utils/statsDb.js`   |
| `devices` / `daily_stats` / `device_daily` / `stats_exclusions` / `meta` | 客户端统计                                                        | `utils/statsDb.js`   |
| `md_files`                                                               | MD 文档元信息（原文件名、标题、大小、上传时间）                   | `utils/mdDb.js`      |
| `courseware`                                                             | HTML 正文、课件标题、原文件名和上传时间，不在公开静态目录保存副本 | `utils/coursesDb.js` |
| `courses` / `course_lessons`                                             | 课程信息、发布状态和按 position 排列的课件引用                    | `utils/coursesDb.js` |

`upload_date`、`counted_date` 和统计里的 `date` 仍是 `YYYY-MM-DD` 文本，按 `Asia/Shanghai` 的本地日。同一产品下，去掉首尾空格后的非空账号全局唯一。

连接池上限用 `PG_POOL_MAX`，默认 `20`。

## 从旧版本升级

首次启动自动完成，并且可以手动预演或对账：

```powershell
npm run db:migrate -- --dry-run
npm run db:verify
```

- 启动时先初始化认证库，再执行 `initBusinessDb()` 幂等创建上面的业务表，然后只读迁移遗留数据。
- 遗留来源按 `DATA_DIR`（默认 `./data`）查找：优先 `app.db`，否则 `stats.db`，再否则 `appVersions.json`。没有任何遗留文件时只写一条
  `meta.sqlite_business_migrated` 标记。
- 迁移前会在内存里把统计产品从商店应用拆开、去掉 IPv4 映射前缀 `::ffff:`，并按账号合并重复设备。写入使用 `ON CONFLICT`
  幂等更新，对账通过后才提交。
- **不删除、不改名** `data/app.db`。确认稳定几天后，可自行把它挪到 `backups/`。
- 旧账号仍在认证启动时迁入 `"user"` / `"account"`。没有任何账号时创建默认管理员 `admin` / `admin`。登录后尽快改密。库里最后一个
  admin 不能删除，也不能降级。
- 已有迁移标记时再次启动会直接跳过，不再打开 SQLite。停写窗口里要用源库覆盖式补齐时，执行 `npm run db:migrate -- --force`。

## 备份

一条 `pg_dump` 即可备份账号、会话、应用版本、统计、课程、课件正文和文档元信息。不要再单独备份 SQLite。

```powershell
.\deploy\backup-pg.ps1
```

```powershell
.\deploy\backup-pg-native.ps1
```
