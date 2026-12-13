# dummy

Node.js + Express 测试服务。Nginx 对外提供 80/443，Node 只监听本机 5000。公网访问 80 时，除 `/.well-known/acme-challenge/` 外会跳到 HTTPS；本机和局域网私网地址仍使用 HTTP。按运行环境选择下面一种方式，三套配置互不覆盖。每种方式按
**首次运行**、**日常运行** 查阅。

功能说明、数据存储、公网 IP HTTPS 与环境变量见文末文档索引。

## 方式一：Docker Compose（PostgreSQL + Node + Nginx）

适用于 Linux、本机和已启用 WSL2 的 Windows。[docker-compose.yml](docker-compose.yml) 编排 3 个容器，启动后直接访问
`http://localhost/apps`、`http://localhost/admin`、`http://<局域网IP>/apps`。

- `dummy-pg`（PostgreSQL 17）：仅映射本机 `127.0.0.1:5433`
- `dummy-app`（Node 22 Alpine）：容器内监听 5000，宿主机只映射 `127.0.0.1`。挂载 `./data`、`./logs`、`./public/{files,app-assets,images,markdowns}`、`./deploy/nginx`
  ，以及只读 `./.git`
- `dummy-nginx`（Nginx Alpine）：监听 `80 / 443`，挂载 `./deploy/nginx`，保留 `/` 静态下载站；每 30 秒检查
  `deploy/nginx/conf/ssl` 与证书目录并热重载

### 首次运行

```powershell
# 生成 .env、停掉宿主机旧 node.exe / nginx.exe、构建并验收
.\deploy\deploy.ps1
```

```powershell
# 不经过脚本时
docker compose up -d --build
```

申请公网 IP 证书（`dummy-nginx` 会在 30 秒内加载）：

```powershell
docker compose exec app npm run https:setup
```

### 日常运行

容器使用 `restart: unless-stopped`，关闭终端或重启后会自动拉起。之前执行过 `docker compose stop` 时，在仓库根目录拉起（不重新构建）：

```powershell
docker compose up -d
```

### 更新与维护

```powershell
# 拉取最新代码并更新
.\deploy\deploy.ps1 -Pull
```

```powershell
# PostgreSQL 备份（账号、会话、应用版本、统计、课程、课件、文档元信息），输出到 ./backups/，默认保留 14 天
.\deploy\backup-pg.ps1
```

## 方式二：Windows Server 原生脚本（免 Docker）

适用于不能开嵌套虚拟化的阿里云 Windows Server。宿主机直接跑 Node 与 Nginx，沿用 `deploy/nginx/conf/nginx.conf`。

### 首次运行

1. 安装 Node.js `v22.13+`，以及 [PostgreSQL 17 Windows 安装包](https://www.postgresql.org/download/windows/)
   （安装程序会注册系统服务）。需要无端口的 80/443 访问时，把 Windows 版 `nginx.exe` 放进 `deploy/nginx/`。
2. 用**管理员 PowerShell** 执行。脚本会注册 `SYSTEM` 开机自启与崩溃拉起，并放行 `80 / 443`。Node 的 5000 只监听 `127.0.0.1`，脚本会删掉已有的 5000 入站规则。

```powershell
# 生成 .env、拉起 PostgreSQL、建 dummy 库、装依赖、启动 Node 与 Nginx 并验收
.\deploy\deploy-win-native.ps1
```

同一台机器上如果 Docker 的 `dummy-app` / `dummy-nginx` 还在跑，脚本会停下来并提示。切换前先执行
`docker compose stop app nginx`。

公网 IP 证书见 [docs/ip-https.md](docs/ip-https.md)。签发成功后若脚本提示未检测到 Nginx，按该文档里的命令启动
`deploy/nginx`，443 才会开始监听。

### 日常运行

用管理员完成首次部署后，开机由 PostgreSQL 系统服务和计划任务 `Dummy-Node-App`、`Dummy-Nginx` 拉起。确认是否在跑：

```powershell
.\deploy\deploy-win-native.ps1 -Action status
```

执行过 `-Action stop`，或计划任务尚未注册时，再执行一次部署脚本。脚本沿用现有 `.env`，不会 `git pull`：

```powershell
.\deploy\deploy-win-native.ps1
```

计划任务已注册、当前处于停止时：

```powershell
Start-ScheduledTask -TaskName 'Dummy-Node-App'
```

```powershell
Start-ScheduledTask -TaskName 'Dummy-Nginx'
```

临时在当前窗口启动（关闭窗口后进程退出，重启也不会自动拉起）：

```powershell
node app.js
```

```powershell
.\deploy\nginx\nginx.exe -p .\deploy\nginx -c conf/nginx.conf
```

### 更新与维护

```powershell
# 拉取最新代码并更新
.\deploy\deploy-win-native.ps1 -Pull
```

```powershell
.\deploy\deploy-win-native.ps1 -Action stop
```

```powershell
.\deploy\deploy-win-native.ps1 -Action uninstall
```
```powershell
# PostgreSQL 备份（账号、会话、应用版本、统计、文档元信息），输出到 ./backups/，默认保留 14 天
.\deploy\backup-pg-native.ps1
```

```powershell
# 每天 03:00 自动备份（管理员 PowerShell）
.\deploy\backup-pg-native.ps1 -RegisterDailyTask
```

## 方式三：本地开发（PostgreSQL 用容器，Node 本机直跑）

### 首次运行

准备 `.env` 并安装依赖。首次启动会在 PostgreSQL 中建好认证表和业务表，并把旧 `data/app.db` 里的账号和业务数据迁入同一个库。SQLite
文件原样保留，确认稳定后再自行归档。

```powershell
Copy-Item .env.example .env   # 已有 .env 则跳过，并让 DATABASE_URL 与 POSTGRES_PASSWORD 一致
```

```powershell
npm install
```

### 日常运行

先起数据库，再起 Node：

```powershell
docker compose up -d postgres
```

```powershell
npm start
```

本机试用 Passkey 时打开 `http://localhost/admin` 或 `http://localhost:5000/admin`。

不使用容器 Nginx 时，在仓库根目录另开 Nginx。`-p` 指定前缀后，Nginx 才能读到 `conf/nginx.conf` 和后来签发的证书。

```powershell
# Windows（nginx.exe 放在 deploy/nginx/）
.\deploy\nginx\nginx.exe -p .\deploy\nginx -c conf/nginx.conf
```

```powershell
# Linux、macOS
sudo nginx -p deploy/nginx
```

## 文档

- [公网 IP HTTPS](docs/ip-https.md)
- [数据存储](docs/storage.md)
- [功能与管理接口](docs/features.md)（课程与课件、图床、MD、统计、用户管理）
- [多端登录与 Passkey](docs/multi-client-auth.md)
- [客户端统计上报](docs/client-stats.md)
- [开发与环境变量](docs/development.md)
- [Next.js + Drizzle 演进方案（Phase 2）](docs/nextjs-migration-plan.md)
