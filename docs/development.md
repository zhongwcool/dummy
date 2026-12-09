# 开发说明

部署步骤见仓库根目录 [README.md](../README.md)。本文给本机改代码时用。

## 运行环境

- Node.js `>= 22.13`（使用内置 `node:sqlite`）
- 数据库：Docker Compose 里的 PostgreSQL 17，或本机 PostgreSQL 17
- 依赖以 `package.json` 为准。认证用 Better Auth，HTTP 框架是 Express 4

本地只起数据库和 Node 的命令在 README 方式三。

## 环境变量

复制 `.env.example` 为 `.env`。方式一、方式二的部署脚本在首次运行时会生成带随机密钥的 `.env`。

```text
PORT=5000
HOST=127.0.0.1
HTTP_PORT=80
HTTPS_PORT=443
NODE_ENV=production

POSTGRES_USER=dummy
POSTGRES_PASSWORD=replace_with_strong_random_password
POSTGRES_DB=dummy
PG_PORT=5433
DATABASE_URL=postgresql://dummy:replace_with_strong_random_password@127.0.0.1:5433/dummy

BETTER_AUTH_SECRET=replace_with_at_least_32_random_hex_chars
JWT_SECRET=replace_with_at_least_32_random_hex_chars
BETTER_AUTH_URL=http://localhost:5000

AUTH_ALLOW_SIGNUP=true
PASSKEY_RP_ID=localhost
PASSKEY_RP_NAME=Dummy Account Center
CORS_ORIGINS=http://localhost:5000,http://localhost
```

补充：

- `BETTER_AUTH_SECRET` 至少 32 位。未配置时回退读取 `JWT_SECRET`。生产环境用 `openssl rand -hex 32` 生成，开发、测试、生产各用各的。
- 对外使用自己的域名时，同时改 `BETTER_AUTH_URL`、`PASSKEY_RP_ID`、`CORS_ORIGINS`。Passkey
  的域名限制见 [multi-client-auth.md](multi-client-auth.md)。
- `HOST`：Node 监听地址，默认 `127.0.0.1`。Docker 容器内由 Compose 设为 `0.0.0.0`，宿主机端口仍只绑定回环。
- `DATA_DIR`：SQLite 与迁移源文件所在目录，默认 `./data`。
- `DISABLE_IP_HTTPS_RENEW=true`：关闭进程内的 IP 证书自动续期。见 [ip-https.md](ip-https.md)。
- `.env` 已在 `.gitignore` 中，不要提交。

## 目录

```text
├── app.js                 # 入口
├── lib/auth.js            # Better Auth
├── middleware/            # 鉴权、上传
├── routes/                # account、users、update、imageBed、mdBed、stats
├── utils/                 # db、usersDb、appsDb、statsDb、mdDb、ipHttps
├── scripts/setup-ip-https.js
├── deploy/                # Compose 脚本、Windows 原生脚本、nginx
├── public/                # 页面与上传文件
├── data/app.db            # SQLite（git 忽略）
├── docs/
├── .env.example
└── package.json
```

业务数据怎么分库见 [storage.md](storage.md)。

## 许可证

ISC
