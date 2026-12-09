# dummy

> 停止npm：Get-Process -Name node | Stop-Process -Force

Node.js + Express 实现简易测试api

## 启动与部署

本项目同时支持 **Docker Compose 全栈容器部署** 与 **Windows Server 原生脚本部署**（两套配置完全独立共存，可按服务器环境自由切换）。

### 方式一：Docker Compose 一键全栈部署（PostgreSQL + Node + Nginx，推荐 Linux / 本机 / 支持 WSL2 的环境）

[docker-compose.yml](docker-compose.yml) 已统一编排 **3 个容器**，启动后即可直接**不带端口**访问（
`http://localhost/apps`、`http://localhost/admin`、`http://<局域网IP>/apps`），无需在宿主机手动下载或双击 `nginx.exe`
，关闭命令行窗口或服务器重启后会自动常驻恢复（`restart: unless-stopped`）：

- `dummy-pg`（PostgreSQL 17）：仅映射本机 `127.0.0.1:5433`
- `dummy-app`（Node 22 Alpine）：持久化挂载 `./data`、`./logs`、`./public/{files,app-assets,images,markdowns}`、
  `./deploy/nginx` 与只读 `./.git`
- `dummy-nginx`（Nginx Alpine）：监听 `80 / 443` 端口，挂载 `./deploy/nginx`，保留原有 `/` 静态下载站，且每 30 秒自动检测
  `deploy/nginx/conf/ssl` 与 `certs` 变更并热重载 HTTPS 证书

```powershell
# Windows 一键部署（首次自动生成强随机 .env，自动停掉宿主机旧 node.exe / nginx.exe，构建启动三容器并验收）
.\deploy\deploy.ps1

# 拉取最新代码并一键更新上线
.\deploy\deploy.ps1 -Pull

# 或直接使用标准 Docker Compose 命令
docker compose up -d --build
```

容器模式下如需申请公网 IP 免费 HTTPS 证书，直接在容器内执行（`dummy-nginx` 会在 30 秒内自动热重载生效）：

```powershell
docker compose exec app npm run https:setup
```

PostgreSQL 备份（输出至 `./backups/`，默认保留最近 14 天，可挂到 Windows 计划任务每日执行）：

```powershell
.\deploy\backup-pg.ps1
```

### 方式二：Windows Server 原生一键脚本部署（免 Docker，推荐阿里云普通 Windows Server）

适用于不支持嵌套虚拟化（无法安装 Docker Desktop / WSL2）的阿里云普通 Windows Server ECS，保留宿主机直跑架构，并完全兼容原有
`deploy/nginx/conf/nginx.conf`：

1. **前置依赖**：安装 Node.js `v22.13+`
   与官方 [PostgreSQL 17 Windows 安装包](https://www.postgresql.org/download/windows/)（自动注册系统服务；若需无端口
   80/443 访问，将 Windows 版 `nginx.exe` 放入 `deploy/nginx/`）。
2. **一键部署与日常运维**（建议以**管理员 PowerShell** 运行，可自动注册 `SYSTEM` 级开机后台自启 + 崩溃自动拉起任务，并放行
   `80 / 443 / 5000` 防火墙端口）：

```powershell
# 首次一键部署（自动生成 .env、拉起 PostgreSQL 服务、自动建 dummy 库、装依赖、启动 Node 与 Nginx 并健康验收）
.\deploy\deploy-win-native.ps1

# 后续拉取最新代码并一键更新上线
.\deploy\deploy-win-native.ps1 -Pull

# 查看运行状态 / 停止宿主机服务 / 卸载开机自启任务
.\deploy\deploy-win-native.ps1 -Action status
.\deploy\deploy-win-native.ps1 -Action stop
.\deploy\deploy-win-native.ps1 -Action uninstall
```

3. **原生 PostgreSQL 备份与每日定时任务**（自动探测本机 `pg_dump.exe`，输出至 `./backups/`，默认保留 14 天）：

```powershell
# 手动立即备份
.\deploy\backup-pg-native.ps1

# 注册每日凌晨 03:00 自动备份计划任务（需管理员 PowerShell）
.\deploy\backup-pg-native.ps1 -RegisterDailyTask
```

> 若同一台机器已运行 Docker 模式的 `dummy-app` / `dummy-nginx`，原生脚本会自动拦截冲突并提示，不会误杀正在运行的容器；如需切换，先执行
> `docker compose stop app nginx` 即可。

### 方式三：本地开发调试（仅 PostgreSQL 走 Docker，Node 本机直跑）

```powershell
# 1. 仅启动 PostgreSQL 容器（映射本机 127.0.0.1:5433）
docker compose up -d postgres

# 2. 本机启动 Node（首次启动自动建表并无感迁移旧 data/app.db 的 users 表账号）
npm start
```

> 本地体验系统 Passkey（Windows Hello / Touch ID）时，请通过 `http://localhost/admin`（或 `http://localhost:5000/admin`、生产环境
> HTTPS 域名）访问。

### 手动独立运行宿主机 Nginx（仅方式三不使用容器 Nginx 时需要）

#### Windows
把 `nginx.exe` 放进 `deploy/nginx` 后双击

#### Linux、macOS
在仓库根目录执行 
```powershell
sudo nginx -p deploy/nginx
```

## 免费公网 IP HTTPS（无需域名与备案）

内置纯 Node.js 零依赖 Let's Encrypt ACME v2 客户端（`shortlived` 约 6 天短期 IP 证书），同时保留 `80` 端口
HTTP（不破坏已发版老客户端）并开启 `443` 端口 HTTPS：

1. **放行端口**：在云服务器安全组入方向放行 TCP **`80`** 与 **`443`**（`0.0.0.0/0`）。
2. **启动基础服务**：确认 `node app.js` 与 `deploy/nginx` 已正常运行（80 端口可访问）。
3. **一键申请并生效**（在云主机仓库根目录，建议用管理员 PowerShell 执行以自动放行 Windows 防火墙 443 端口）：
   ```powershell
   npm run https:setup
   # 或手动指定公网 IP：
   npm run https:setup -- --ip 47.100.194.111
   ```
4. **自动续期与状态查看**：
    - 签发成功后，`node app.js` 运行期间每小时自动检查证书，剩余有效期不足 72 小时会自动向 Let's Encrypt 静默续期并热重载
      Nginx（可通过 `DISABLE_IP_HTTPS_RENEW=true` 关闭）。
    - 查看证书与剩余时长：`npm run https:status`；手动触发续期：`npm run https:renew`。

## 简易图床

- 公开页：`/image`（或 `/image.html`）
- 管理页：`/admin/image`（需登录）
- 上传接口：`POST /api/image/upload`
- 列表接口：`GET /api/image/list`（按上传时间倒序）
- 删除接口：`DELETE /api/image/:filename`
- 字段名：`image`
- 限制：仅支持 `jpg/jpeg/png/gif/webp`，且单张图片不超过 `1MB`
- 上传成功后返回 `imageUrl`，可直接访问
- 图片展示：左侧默认按日期分组，组内按上传时间倒序

## MD 图床

- 公开页：`/md`（或 `/md.html`）
- 独立预览页：`/md/:id`（支持 GitHub 最新 GFM 风格、Alerts、代码高亮、KaTeX 公式、Mermaid 图表、脚注、目录大纲与亮暗主题切换）
- 管理页：`/admin/md`（需登录）
- 上传接口：`POST /api/md/upload`（字段名：`file`）
- 列表接口：`GET /api/md/list`（按上传时间倒序）
- 详情接口：`GET /api/md/file/:id`
- 删除接口：`DELETE /api/md/:filename`（需 token）
- 限制：仅支持 `.md / .markdown / .mdown / .mkd`，单文件不超过 `5MB`
- 文档展示：固定宽度圆角长方形列表项，默认按日期分组，组内按上传时间倒序

## 客户端统计

管理页：`/admin/stats`（需 admin 登录）

数据在 `data/app.db`（见下方「数据存储」）。已登录按 `appId + account` 一行，未登录按 `deviceId` 一行。打开次数按自然日写入；心跳（`event=heartbeat`）不计次。明细里可把 IP 或账号加入排除名单，命中后不再计入日活 / 打开次数 / 趋势，列表仍显示。

**客户端接入（Android / Windows 等）见 [docs/client-stats.md](docs/client-stats.md)。** 在其它仓库改客户端时，Cursor 使用个人 skill `client-stats-report`。

### 管理接口（需 admin token）

- `GET /api/stats/products` - 产品列表
- `GET /api/stats/:appId/summary` - 概览（可加 `?platform=`，含日/周/月打开次数）
- `GET /api/stats/:appId/devices` - 明细（`platform` / `version` / `q` / `page` / `pageSize`，`q` 搜 IP / 机型 / 账号 / deviceId）
- `GET /api/stats/:appId/devices/:deviceId/daily?days=30` - 单设备每日打开次数
- `GET /api/stats/:appId/trend?days=30` - 日活与打开次数趋势
- `GET /api/stats/:appId/exclusions` - 排除名单
- `POST /api/stats/:appId/exclusions` - 加入排除名单 `{ "kind": "ip"|"account", "value": "..." }`
- `DELETE /api/stats/:appId/exclusions?kind=ip&value=...` - 移出排除名单
- `PUT /api/stats/:appId` - 修改显示名 `{ "appName": "..." }`
- `DELETE /api/stats/:appId` - 删除该产品全部统计

## 数据存储

本项目采用「认证先行上 PostgreSQL + 现有业务保留 SQLite」的渐进式存储架构，便于后期无缝迁往 React / Next.js：

- **PostgreSQL（`DATABASE_URL`，由 `lib/auth.js` 与 `utils/usersDb.js` 管理）**：通过 Better Auth 自动维护 `user`、`session`、
  `account`、`passkey`、`deviceCode`、`jwks`、`verification` 等表，承载网页 Cookie 会话、手机 App / 电脑客户端 `Bearer`
  Token、设备码登录与系统 Passkey 通行密钥。
- **SQLite（`data/app.db`，Node 内置 `node:sqlite` WAL 模式）**：继续存放应用版本、客户端统计与 MD 文档元信息：

| 表                                                                       | 用途                                                              | 访问模块           |
|--------------------------------------------------------------------------|-------------------------------------------------------------------|--------------------|
| `apps`                                                                   | 应用商店的应用（包名、显示名、logo / banner）                     | `utils/appsDb.js`  |
| `app_versions`                                                           | 每个应用的版本记录，`version_code` 最大者即最新版                 | `utils/appsDb.js`  |
| `products`                                                               | 客户端统计的产品档案，按上报的 appId 自动建档，与 `apps` 互不影响 | `utils/statsDb.js` |
| `devices` / `daily_stats` / `device_daily` / `stats_exclusions` / `meta` | 客户端统计                                                        | `utils/statsDb.js` |
| `md_files`                                                               | MD 图床文档元信息（原文件名、标题、大小、上传时间）               | `utils/mdDb.js`    |

> **多端登录、系统 Passkey、电脑客户端设备码授权与手机 App
> 接入规范见 [docs/multi-client-auth.md](docs/multi-client-auth.md)。**

APK、图片与 Markdown 本体仍是磁盘文件（`public/files/`、`public/app-assets/`、`public/images/`、`public/markdowns/`
），库里只存地址或元信息。

**从旧版本升级**：首次启动时自动完成，无需手工操作。

- `data/stats.db` 会 checkpoint 后改名为 `data/app.db`，原有统计表原样保留；
- 若曾把统计产品并进 `apps` 表，启动时会拆回独立的 `products` 表，商店只留下有版本的应用；
- `data/users.json`、`data/appVersions.json` 导入对应表后改名为 `*.json.migrated`，确认无误后可删除；
- 若 `users` 表仍为空（全新部署），会创建默认管理员 `admin` / `admin`。请登录后尽快改密。不能删除或降级库里最后一个 admin 角色；
- 升级前请先停掉旧进程，否则 Windows 下改名会因文件被占用而失败。

可用环境变量 `DATA_DIR` 指定数据目录（默认 `./data`）。备份时不要直接复制 `app.db`（WAL 模式下部分数据还在 `-wal` 文件里），用 `sqlite3 data/app.db ".backup backup.db"` 或先停服再复制整个 `data/` 目录。

## 运行必要条件

### 系统要求

- Node.js (v22.13.0 或更高版本，使用内置 sqlite)
- npm (v6.0.0 或更高版本)

### 主要依赖

- Express.js (^4.21.2) - Web 应用框架
- CORS (^2.8.5) - 跨域资源共享中间件
- body-parser - 请求体解析中间件
- dotenv - 环境变量配置
- jsonwebtoken - JWT 认证
- bcryptjs - 密码加密
- morgan - HTTP 请求日志
- cookie-parser - Cookie 解析

## 安装和运行步骤

1. 克隆此仓库到本地
   ```bash
   git clone <仓库地址>
   cd dummy
   ```

2. 安装项目依赖
   ```bash
   npm install
   ```
3. 创建 `.env` 文件并配置环境变量
   可以使用 openssl 命令生成 JWT 密钥
   ```bash
   openssl rand -hex 32
   ```
   将生成的密钥添加到 `.env` 文件中
   ```text
   JWT_SECRET=your_generated_secret_key
   ```

4. 启动服务器
   ```bash
   # 使用标准版本
   node app.js
   ```
   服务器默认将在 http://localhost:5000 启动

## API 文档

### 多端认证与 Passkey（Better Auth）

- `POST /api/auth/sign-up/email` - 公开注册（支持同时传入 `username`，默认角色 `member`）
- `POST /api/auth/sign-in/username` / `POST /api/auth/sign-in/email` - 用户名或邮箱登录（网页写 Cookie，手机/电脑读
  `set-auth-token` / `token`）
- `POST /api/auth/sign-out` - 销毁当前服务端会话
- `GET /api/auth/get-session` - 获取当前会话
- `GET /api/auth/token` / `GET /api/auth/jwks` - 签发 JWT 与暴露 JWKS 公钥集
- `POST /api/auth/device/code` / `POST /api/auth/device/token` / `/device` - 电脑客户端 RFC 8628 设备码授权登录
- `/api/auth/passkey/*` - 系统 Passkey（WebAuthn）注册、登录与管理

### 个人账号与在线设备自服务（需登录，全部角色可用）

- `GET /api/account/me` - 获取当前用户档案与会话信息
- `PUT /api/account/profile` - 修改显示名与邮箱
- `POST /api/account/change-password` - 修改密码（可选踢出其他设备）
- `GET /api/account/sessions` - 列出网页 / 手机 / 电脑在线设备
- `DELETE /api/account/sessions/:sessionId` - 远程踢出单台设备
- `POST /api/account/sessions/revoke-others` - 一键退出其他所有设备

### 用户管理（需 `admin` 权限）

- `GET /api/users` - 获取用户列表（含在线设备数、Passkey 数、封禁状态、`canDelete` / `isLastAdmin`）
- `POST /api/users` - 创建新用户
- `PUT /api/users/:username` - 更新用户信息/角色/封禁状态（变更角色、改密或封禁会即时踢出全端会话；不能取消/封禁最后一个管理员）
- `POST /api/users/:username/revoke-sessions` - 强制下线指定用户的全部设备
- `DELETE /api/users/:username` - 删除用户（需在请求体传 `confirmPassword` 二次验密）

## 开发说明

### 项目结构

```
project/
  ├── middleware/
  │   └── auth.js          # 认证相关中间件（验证token和角色）
  ├── utils/
  │   ├── db.js            # SQLite 连接、建表、旧数据迁移
  │   ├── usersDb.js       # 账号读写
  │   ├── appsDb.js        # 应用与版本读写
  │   └── statsDb.js       # 客户端统计读写与每日聚合
  ├── routes/
  │   ├── auth.js          # 认证路由（登录、登出、验证token）
  │   ├── users.js         # 用户管理路由
  │   ├── update.js        # 应用版本发布与更新检查
  │   └── stats.js         # 客户端统计上报与查询
  ├── data/
  │   └── app.db           # 全部业务数据（git 忽略）
  ├── app.js              # 应用主入口
  ├── package.json        # 项目配置
  ├── .env               # 环境变量配置
  └── README.md          # 项目说明文档
```

### 模块说明

1. **middleware/** - 中间件目录
    - `auth.js` - JWT token验证和角色权限控制

2. **utils/** - 工具函数目录
    - `db.js` - 统一 SQLite 连接、建表与旧 JSON / stats.db 迁移
    - `usersDb.js` - 账号数据访问
    - `appsDb.js` - 应用与版本数据访问
    - `statsDb.js` - 客户端统计读写与每日聚合

3. **routes/** - 路由目录
    - `auth.js` - 用户认证相关接口
    - `users.js` - 用户管理相关接口
    - `update.js` - 应用版本发布与更新检查
    - `stats.js` - 客户端统计上报与管理查询

4. **data/** - 数据存储目录
    - `app.db` - 全部业务数据（SQLite，见「数据存储」）

### 环境变量配置

创建 `.env` 文件在项目根目录，包含以下配置：

```
# 服务器运行端口
PORT=5000

# 运行环境（development/production）
NODE_ENV=development

# JWT 密钥 - 用于用户认证token的加密和解密
# 生产环境中请使用足够长的随机字符串（至少32位）
# 示例：JWT_SECRET=your-random-secret-key-32-characters
JWT_SECRET=your_jwt_secret_key
```

> 注意：
> 1. `.env` 文件包含敏感信息，确保将其添加到 `.gitignore` 中
> 2. 不同环境（开发、测试、生产）应使用不同的 JWT_SECRET
> 3. 生产环境的 JWT_SECRET 应定期更换

## 问题反馈

如有问题或建议，请提交 Issue。

## 许可证

ISC