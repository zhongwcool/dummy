# 数据存储

认证放在 PostgreSQL，其余业务仍在 SQLite，方便以后迁到 React / Next.js 时只搬认证库。

- **PostgreSQL**（`DATABASE_URL`，由 `lib/auth.js` 与 `utils/usersDb.js` 管理）：Better Auth 维护 `user`、`session`、
  `account`、`passkey`、`deviceCode`、`jwks`、`verification`。网页用 Cookie，手机 App 与电脑客户端用 Bearer Token，另有设备码登录和系统
  Passkey。接入方式见 [multi-client-auth.md](multi-client-auth.md)。
- **SQLite**（`data/app.db`，Node 内置 `node:sqlite`，WAL 模式）：应用版本、客户端统计、MD 文档元信息。

| 表                                                                       | 用途                                                          | 访问模块           |
|--------------------------------------------------------------------------|---------------------------------------------------------------|--------------------|
| `apps`                                                                   | 应用商店中的应用（包名、显示名、logo / banner）               | `utils/appsDb.js`  |
| `app_versions`                                                           | 每个应用的版本，`version_code` 最大者为最新版                 | `utils/appsDb.js`  |
| `products`                                                               | 客户端统计的产品档案，按上报的 appId 自动建档，与 `apps` 分开 | `utils/statsDb.js` |
| `devices` / `daily_stats` / `device_daily` / `stats_exclusions` / `meta` | 客户端统计                                                    | `utils/statsDb.js` |
| `md_files`                                                               | MD 文档元信息（原文件名、标题、大小、上传时间）               | `utils/mdDb.js`    |

APK、图片和 Markdown 正文在磁盘上：`public/files/`、`public/app-assets/`、`public/images/`、`public/markdowns/`。库里只存地址或元信息。

## 从旧版本升级

首次启动时自动完成。

- `data/stats.db` 做 checkpoint 后改名为 `data/app.db`，原有统计表保留。
- 若统计产品曾并进 `apps` 表，启动时拆回独立的 `products` 表，商店只留下有版本的应用。
- `data/users.json`、`data/appVersions.json` 导入对应表后改名为 `*.json.migrated`，确认无误后可删除。
- `users` 表为空（全新部署）时创建默认管理员 `admin` / `admin`。登录后尽快改密。库里最后一个 admin 不能删除，也不能降级。
- 升级前先停掉旧进程。Windows 上文件被占用时改名会失败。

环境变量 `DATA_DIR` 可改数据目录，默认 `./data`。

备份不要直接复制正在使用的 `app.db`：WAL 模式下一部分数据还在 `-wal` 文件里。用下面任一方式：

```powershell
sqlite3 data/app.db ".backup backup.db"
```

或者先停服，再复制整个 `data/` 目录。PostgreSQL 备份用仓库里的 `deploy/backup-pg.ps1`（容器）或
`deploy/backup-pg-native.ps1`（原生安装）。
