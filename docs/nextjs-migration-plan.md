# Phase 2 演进实现方案：平滑迁移至 React + Next.js + Drizzle ORM（全量 PostgreSQL）

> **文档定位**：本文档是 `dummy` 项目在完成 Phase 1（Better Auth + PostgreSQL 17 认证升级与 Docker Compose 3 容器化）后的
> **Phase 2 技术设计书与分阶段迁移蓝图**。
> 当前仓库仍运行 Express + 静态 HTML（认证在 PostgreSQL，业务在 SQLite）；本文档指导后续启动架构重构时的工程搭建、数据库迁移、大文件存储改造与
> Nginx 无停机渐进切流。

---

## 1. 背景、演进目标与四大「零中断」原则

### 1.1 当前架构基线（Phase 1 已就绪）

| 层级               | 当前实现                                                                                      | 痛点 / 演进动因                                                              |
|:-------------------|:----------------------------------------------------------------------------------------------|:-----------------------------------------------------------------------------|
| **前端页面**       | `public/*.html` + 原生 JS + `public/js/admin-common.js`（及 esbuild 打包的 `auth-client.js`） | 跨页面 UI 复用困难、缺类型检查、大列表与图表交互维护成本高、公开页缺 SSR/SEO |
| **认证与会话**     | Better Auth `1.7.x` + `@better-auth/passkey` + PostgreSQL 17（`lib/auth.js`）                 | **已解耦**：认证表与多端会话已落库 PostgreSQL，可直接被 Next.js 原生接管     |
| **业务数据**       | `node:sqlite` (`data/app.db`) 存 8 张业务表（应用/版本、统计、图床元信息、MD 元信息）         | 仍存在 PG + SQLite 双库运维；跨库关联查询与统一备份不便                      |
| **入口与静态资源** | `dummy-nginx` 反代 `dummy-app:5000`，同时保留 `/` 静态文件下载站与 30s 证书热重载             | 具备天然的 **Strangler Fig（绞杀者模式）** 按路由灰度切流条件                |

### 1.2 演进目标

1. 在仓库子目录 `web/` 下构建 **Next.js (App Router + TypeScript + Tailwind CSS v4 + shadcn/ui)** 全栈工程，以
   `output: 'standalone'` 独立容器运行。
2. 复用现有 PostgreSQL 17 实例（同一 `DATABASE_URL`），通过 `toNextJsHandler(auth)` 与 `better-auth/react` 实现
   **用户与多端登录态零感知切换**。
3. 使用 **Drizzle ORM** 将 SQLite 剩余 8 张业务表一次性规范迁入 PostgreSQL，统一数据存储与备份链路。
4. 通过 `dummy-nginx` 按路由分批切流（M1 → M5），最终退役旧 Express 进程（`app.js`）、`public/*.html` 与 `data/app.db`。

### 1.3 四大「零中断」核心原则

1. **认证零迁移**：不重建、不清空现有 PostgreSQL 中的 7 张 Better Auth 表（`"user"`、`"session"`、`"account"`、`"passkey"`、
   `"deviceCode"`、`"jwks"`、`"verification"`）与 `"auth_app_meta"`；沿用相同的 `BETTER_AUTH_SECRET`、`bcryptjs` 密码校验器及
   `trustedOrigins` / Passkey 配置，所有已登录 Web Cookie、App Bearer Token、已绑定的 Passkey 与账号密码 100% 持续有效。
2. **客户端契约 100% 兼容**：已发布的 Android / iOS / Windows / macOS 客户端依赖的接口路径、HTTP 方法、请求头（
   `Authorization: Bearer`、`X-Auth-Token`）与 JSON 响应字段名保持完全一致：
    - `/api/auth/*`（登录、注册、设备码授权、Passkey、JWKS）
    - `/api/update`、`/api/update/apps`、`/api/update/check`、`/api/update/history`
    - `/api/stats/report`
    - `/api/image/list`、`/api/md/list`、`/api/md/file/:id`、`/api/version`
    - 公开下载与访问路径：`/`（Nginx 静态下载站保持不变）、`/files/*.apk`、`/files/*.ipa`、`/images/*`、`/markdowns/*`、
      `/app-assets/*`、`/apps`、`/details?pn=...`、`/md/:id`
3. **Nginx Strangler Fig 渐进切流**：过渡期内 `dummy-app`（Express `:5000`）与 `dummy-web`（Next.js `:3000`）并存；按里程碑在
   `deploy/nginx/conf/dummy-routes.conf` 逐条修改 `proxy_pass`，任何阶段出现异常均可 **10 秒内切回旧上游**。
4. **动静分离（上传文件脱离 Next.js `public/`）**：Next.js `standalone` 模式下不适合在运行时向 `public/` 动态写入 100MB 级
   APK/图片/MD 文件；所有动态上传统一落盘到独立存储卷 `/app/storage`（直接挂载宿主机原有
   `./public/{files,app-assets,images,markdowns}`，**宿主机存量文件零搬迁**），下载流量由 `dummy-nginx` 通过 `alias` +
   `sendfile on` 零拷贝直出。

---

## 2. 目标技术栈选型

| 维度                  | 选型方案                                                                                                                 | 选用理由与兼容要点                                                                                                                |
|:----------------------|:-------------------------------------------------------------------------------------------------------------------------|:----------------------------------------------------------------------------------------------------------------------------------|
| **全栈框架**          | **Next.js 15+ (App Router)** + React 19 + TypeScript 5                                                                   | RSC 服务端直查 PG，公开页（`/apps`、`/details`、`/md/:id`）原生 SSR；`output: 'standalone'` 镜像体积小、内存可控                  |
| **样式与组件**        | **Tailwind CSS v4** + **shadcn/ui** + `lucide-react` + `sonner`                                                          | 源码可控、无黑盒升级风险；`sonner` 精准承接现有统计页「5 秒可撤销删除 Toast」交互                                                 |
| **数据可视化**        | **Recharts** + **TanStack Table**                                                                                        | 承接 `/admin/stats` 活跃/启动趋势图、平台/版本分布图与设备明细筛选分页                                                            |
| **认证与会话**        | `better-auth` + `better-auth/next-js` + `better-auth/react` + `@better-auth/passkey` + `bcryptjs` + `ipaddr.js`          | 与 Phase 1 同源同库；仅追加 `nextCookies()` 插件，前端用 `useSession()` 替代手写 `admin-common.js`                                |
| **ORM 与数据库**      | **Drizzle ORM** + `drizzle-kit` + `pg` (`Pool`)                                                                          | 轻量零引擎二进制（避免 Prisma 额外查询引擎开销），支持 PostgreSQL 原生复合主键、部分唯一索引（`WHERE`）与 `ON CONFLICT DO UPDATE` |
| **Markdown 渲染**     | `react-markdown` + `remark-gfm` + `remark-math` + `rehype-katex` + `shiki` + `mermaid`                                   | 完整复刻现有 `public/js/md-renderer.js` 的 GFM、GitHub Alerts、KaTeX 公式、代码高亮、Mermaid 图表与自动目录 TOC                   |
| **大文件与 APK 解析** | Node Web Streams + `busboy`（流式落盘 + 边写边算 MD5） + `app-info-parser` 或 `yauzl` + `@devicefarmer/adbkit-apkreader` | **移除旧依赖 `node-apk-parser`**（存在老旧 `debug` 安全隐患）；100MB APK 流式上传内存占用 `< 20MB`                                |
| **后台定时任务**      | Next.js `src/instrumentation.ts`（`register()`）                                                                         | 单容器进程内承接每小时统计维护（`runMaintenance`）与公网 IP 证书续签（`ipHttps.renewIfNeeded`），无需额外引入 Redis/队列          |
| **校验与测试**        | `zod` + `vitest` + Playwright（可选 E2E）                                                                                | 路由入参强校验；沿用并扩展现有 `tests/auth.test.js` 接口契约用例，保证迁移期回归零破坏                                            |

---

## 3. 目标架构与工程目录结构

### 3.1 过渡期与最终期架构拓扑

#### 过渡期架构（M1 ~ M4：Nginx 按路由渐进切流，双进程共用同一 PG）

```mermaid
flowchart LR
    Client["Web / App / Desktop 客户端"] --> Nginx["dummy-nginx (:80 / :443)"]

    Nginx --> StaticSite["静态下载站 (deploy/nginx/html)"]
    Nginx --> Media["上传文件零拷贝直出 (alias /app/storage/*)"]
    Nginx -- "已迁移路由 (M1~M4)" --> NextWeb["dummy-web (Next.js standalone :3000)"]
    Nginx -- "未迁移路由 (逐步缩减)" --> ExpressApp["dummy-app (Express :5000)"]

    NextWeb --> PG["dummy-pg (PostgreSQL 17)"]
    ExpressApp --> PG
    ExpressApp -- "M1 期间暂存业务表, M2 后停写" --> SQLite["data/app.db (SQLite)"]
    NextWeb --> Storage["宿主机 ./public/* 挂载为 /app/storage/*"]
    ExpressApp --> Storage
```

#### 最终期架构（M5 完成后：退役 Express 与 SQLite，回归清爽 3 容器）

```mermaid
flowchart LR
    Client["Web / App / Desktop 客户端"] --> Nginx["dummy-nginx (:80 / :443)"]

    Nginx --> StaticSite["静态下载站 (deploy/nginx/html)"]
    Nginx --> Media["APK / 图片 / MD 直出 (/app/storage/*)"]
    Nginx -- "所有页面与 /api/*" --> NextWeb["dummy-web (Next.js standalone :3000)"]

    NextWeb --> PG["dummy-pg (PostgreSQL 17 全量库)"]
    NextWeb --> Storage["/app/storage (宿主机 ./public/*)"]
    NextWeb -. "instrumentation.ts 定时续签" .-> Certs["deploy/nginx/certs 与 conf/ssl"]
    Nginx -. "30s 检测热重载" .-> Certs
```

### 3.2 `web/` Next.js App Router 目录规划

在现有仓库根目录新增 `web/` 目录（迁移期间与根目录旧 Express 代码完全隔离，互不污染 `package.json`）：

```text
dummy/
├── web/                              # Phase 2 新建 Next.js 工程
│   ├── next.config.ts                # output: 'standalone', images: { unoptimized: true }
│   ├── drizzle.config.ts             # Drizzle Kit PG 迁移配置
│   ├── Dockerfile                    # 多阶段构建（deps -> builder -> standalone runner）
│   ├── package.json
│   ├── scripts/
│   │   └── migrate-sqlite-biz-to-pg.ts   # SQLite 8 张业务表 -> PG 幂等迁移与校验脚本
│   └── src/
│       ├── instrumentation.ts        # 进程启动钩子：每小时统计维护 + IP HTTPS 自动续签
│       ├── middleware.ts             # 轻量路由预检（仅检查会话 Cookie 存在性 + 登录跳回）
│       ├── db/
│       │   ├── index.ts              # 共享 pg.Pool + drizzle(pool, { schema })
│       │   ├── schema.ts             # 8 张业务表 Drizzle Schema（不触碰 Better Auth 表）
│       │   └── migrations/           # drizzle-kit 生成的增量 SQL
│       ├── lib/
│       │   ├── auth.ts               # Better Auth 核心（对齐 lib/auth.js + nextCookies）
│       │   ├── auth-client.ts        # better-auth/react 客户端（含 passkey/username/admin/device）
│       │   ├── rbac.ts               # 4 级角色常量 + 服务端守卫（requireRole / requireApiRole）
│       │   ├── storage.ts            # STORAGE_DIR 路径安全解析、流式落盘、MD5 计算与 APK 解析
│       │   ├── stats-service.ts      # 统计上报、账号去重合并、排除规则、定时清理（PG 事务）
│       │   ├── ip-https.ts           # 复用/移植自 utils/ipHttps.js 的公网 IP 证书续签模块
│       │   └── markdown.ts           # MD 标题提取、安全文件名与列表查询
│       ├── components/
│       │   ├── ui/                   # shadcn/ui 基础组件
│       │   ├── auth/                 # 登录/注册表单、Passkey 绑定管理、多端会话列表
│       │   ├── admin/                # 统一后台侧边栏、顶栏、权限导航、确认弹窗
│       │   ├── stats/                # Recharts 趋势图、设备表、5 秒撤销删除 Toast
│       │   └── md/                   # Markdown 渲染器（GFM/Alerts/KaTeX/Shiki/Mermaid/TOC）
│       └── app/
│           ├── layout.tsx            # 全局字体、ThemeProvider、Sonner Toaster
│           ├── (public)/             # 公开页面组（SSR）
│           │   ├── apps/page.tsx             # /apps 应用商店列表
│           │   ├── details/page.tsx          # /details?pn=... 应用详情与历史版本
│           │   ├── image/page.tsx            # /image 公共图床浏览（兼容 /image.html 重定向）
│           │   └── md/
│           │       ├── page.tsx              # /md 文档列表（兼容 /markdown 重定向）
│           │       └── [id]/page.tsx         # /md/:id 文档在线阅读器
│           ├── (auth)/               # 认证与个人安全页面组
│           │   ├── login/page.tsx            # /login 登录/公开注册/Passkey
│           │   ├── account/page.tsx          # /account 个人账号与多端安全中心
│           │   └── device/page.tsx           # /device RFC 8628 电脑端设备码确认页
│           ├── admin/                # 后台管理页面组（服务端 RSC 角色鉴权）
│           │   ├── layout.tsx                # 统一管理后台壳 + 会话/角色守卫
│           │   ├── page.tsx                  # /admin 后台总览
│           │   ├── account/page.tsx          # /admin/account 复用账户安全组件
│           │   ├── apps/page.tsx             # /admin/apps 应用与 APK 版本管理
│           │   ├── users/page.tsx            # /admin/users 用户与角色管理（仅 admin）
│           │   ├── image/page.tsx            # /admin/image 图床管理
│           │   ├── md/page.tsx               # /admin/md Markdown 文档管理
│           │   └── stats/page.tsx            # /admin/stats 客户端统计大盘
│           └── api/                  # 全量兼容现有 REST 契约的 Route Handlers
│               ├── auth/[...all]/route.ts    # Better Auth 入口
│               ├── account/[...slug]/route.ts
│               ├── users/[[...slug]]/route.ts
│               ├── update/[[...slug]]/route.ts
│               ├── image/[[...slug]]/route.ts
│               ├── md/[[...slug]]/route.ts
│               ├── stats/[[...slug]]/route.ts
│               └── version/route.ts
```

---

## 4. Better Auth 零迁移接入 Next.js

Phase 1 已将认证核心封装在 [lib/auth.js](../lib/auth.js) 并落库 PostgreSQL。迁移到 Next.js 时**无需任何认证表数据迁移**
，只需保持配置完全等价并追加 `nextCookies()` 插件。

### 4.1 服务端认证实例：`web/src/lib/auth.ts`

```ts
import { betterAuth } from 'better-auth';
import { nextCookies } from 'better-auth/next-js';
import { username, admin, bearer, jwt, deviceAuthorization } from 'better-auth/plugins';
import { passkey } from '@better-auth/passkey';
import bcrypt from 'bcryptjs';
import ipaddr from 'ipaddr.js';
import { pool } from '@/db';
import { ROLES } from '@/lib/rbac';

function stripTrailingSlash(url?: string) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function getBaseUrl() {
  return stripTrailingSlash(process.env.BETTER_AUTH_URL || 'http://localhost');
}

function getTrustedOrigins(): string[] {
  const base = getBaseUrl();
  const defaults = [
    base,
    'http://localhost',
    'http://localhost:3000',
    'http://localhost:5000',
    'http://127.0.0.1',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:5000',
  ];
  const extra = String(process.env.CORS_ORIGINS || '')
    .split(',')
    .map(stripTrailingSlash)
    .filter(Boolean);
  return Array.from(new Set([...defaults, ...extra].filter(Boolean)));
}

function isPrivateOrLoopbackOrigin(originUrl: string): boolean {
  if (String(process.env.ALLOW_PRIVATE_LAN_ORIGINS ?? 'true').toLowerCase() === 'false') {
    return false;
  }
  try {
    const parsed = new URL(originUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (host === 'localhost') return true;
    if (!ipaddr.isValid(host)) return false;
    const range = ipaddr.parse(host).range();
    return range === 'private' || range === 'loopback';
  } catch {
    return false;
  }
}

function isSameHostOrigin(originUrl: string, request?: Request): boolean {
  if (!request) return false;
  try {
    const parsed = new URL(originUrl);
    const reqHost = String(request.headers.get('host') || '').trim().toLowerCase();
    return Boolean(reqHost) && parsed.host.toLowerCase() === reqHost;
  } catch {
    return false;
  }
}

function getPasskeyOrigins(): string[] {
  const extra = String(process.env.PASSKEY_ORIGIN || '')
    .split(',')
    .map(stripTrailingSlash)
    .filter(Boolean);
  const origins = extra.length ? extra : getTrustedOrigins();
  const filtered = origins.filter((item) => {
    try {
      const { hostname } = new URL(item);
      return hostname === 'localhost' || !/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);
    } catch {
      return false;
    }
  });
  return filtered.length ? filtered : [getBaseUrl()];
}

export const auth = betterAuth({
  database: pool,
  secret: (process.env.BETTER_AUTH_SECRET || process.env.JWT_SECRET || '').trim(),
  baseURL: getBaseUrl(),
  trustedOrigins: (request) => {
    const list = [...getTrustedOrigins()];
    const rawOrigin = request?.headers.get('origin') || request?.headers.get('referer') || '';
    if (rawOrigin) {
      try {
        const normalized = new URL(rawOrigin).origin;
        if (isPrivateOrLoopbackOrigin(normalized) || isSameHostOrigin(normalized, request)) {
          list.push(normalized);
        }
      } catch {
        // ignore malformed origin
      }
    }
    return Array.from(new Set(list));
  },
  emailAndPassword: {
    enabled: true,
    disableSignUp: String(process.env.AUTH_ALLOW_SIGNUP ?? 'true').toLowerCase() === 'false',
    minPasswordLength: 6,
    password: {
      // 严格保持与 Phase 1 及旧 SQLite 存量密码一致的 bcryptjs 哈希/校验
      hash: async (password) => bcrypt.hash(password, 10),
      verify: async ({ hash, password }) => bcrypt.compare(password, hash),
    },
  },
  user: {
    additionalFields: {
      lastLoginAt: { type: 'string', required: false, input: false },
    },
  },
  session: {
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
  },
  advanced: {
    ipAddress: { ipAddressHeaders: ['x-forwarded-for', 'x-real-ip'] },
  },
  rateLimit: {
    enabled: process.env.AUTH_RATE_LIMIT_ENABLED !== 'false',
    window: 60,
    max: Number(process.env.AUTH_RATE_LIMIT_MAX || 120),
    customRules: {
      '/sign-in/*': { window: 60, max: Number(process.env.AUTH_SIGNIN_RATE_LIMIT_MAX || 15) },
      '/sign-up/*': { window: 60, max: Number(process.env.AUTH_SIGNUP_RATE_LIMIT_MAX || 15) },
    },
  },
  plugins: [
    username({ minUsernameLength: 2, maxUsernameLength: 32 }),
    admin({ defaultRole: ROLES.MEMBER, adminRoles: [ROLES.ADMIN] }),
    bearer(),
    jwt(),
    deviceAuthorization({ verificationUri: '/device' }),
    passkey({
      rpID: (process.env.PASSKEY_RP_ID || 'localhost').trim(),
      rpName: (process.env.PASSKEY_RP_NAME || 'Dummy Account Center').trim(),
      origin: getPasskeyOrigins(),
    }),
    // 必须放在插件列表最后，确保 Server Actions 自动透传 Set-Cookie
    nextCookies(),
  ],
});
```

### 4.2 Route Handler 挂载：`web/src/app/api/auth/[...all]/route.ts`

```ts
import { auth } from '@/lib/auth';
import { toNextJsHandler } from 'better-auth/next-js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const { GET, POST } = toNextJsHandler(auth);
```

### 4.3 React 客户端实例：`web/src/lib/auth-client.ts`

```ts
'use client';

import { createAuthClient } from 'better-auth/react';
import {
  usernameClient,
  adminClient,
  deviceAuthorizationClient,
} from 'better-auth/client/plugins';
import { passkeyClient } from '@better-auth/passkey/client';

export const authClient = createAuthClient({
  // 留空默认同源，兼容 localhost / 局域网 IP / 公网域名与 HTTPS
  plugins: [
    usernameClient(),
    adminClient(),
    deviceAuthorizationClient(),
    passkeyClient(),
  ],
});

export const { useSession, signIn, signUp, signOut } = authClient;
```

### 4.4 两层 RBAC 权限守卫（保留原有 4 级角色体系）

沿用 [utils/roles.js](../utils/roles.js) 的 4 级角色：`admin`（管理员）、`user`（普通后台用户）、`guest`（只读访客）、`member`
（公开注册成员，默认仅可访问个人账户中心与客户端 API）：

1. **轻量边缘拦截（`web/src/middleware.ts`）**：仅使用 `getSessionCookie(request)` 检查会话 Cookie 是否存在；访问 `/admin/*`
   或 `/account` 且无 Cookie 时直接 `302` 重定向至 `/login?redirect=...`。不在 Edge Middleware 中连数据库。
2. **强校验服务端守卫（`web/src/lib/rbac.ts`）**：
    - **页面层（RSC `layout.tsx` / `page.tsx`）**：调用 `auth.api.getSession({ headers: await headers() })` 获取实时会话；若未登录则
      `redirect('/login')`，若角色为 `member` 访问 `/admin/*` 则 `redirect('/account')`，若非 `admin` 访问 `/admin/users`
      则返回 `403` 提示页。
    - **接口层（Route Handlers）**：封装 `requireApiSession(req, allowedRoles)`，同时兼容 `Cookie`、
      `Authorization: Bearer <token>` 与旧客户端历史请求头 `X-Auth-Token`（在调用 `auth.api.getSession` 前将
      `X-Auth-Token` 映射为 `Authorization: Bearer`），未授权统一返回 `401`，角色不足返回 `403`。

---

## 5. Drizzle ORM PostgreSQL 业务表 Schema 与数据迁移

### 5.1 完整业务表 Schema：`web/src/db/schema.ts`

Better Auth 自身的 7 张表继续由 Better Auth 管理，**Drizzle 仅声明和管理从 SQLite 迁出的 8 张业务表**（在
`drizzle.config.ts` 中使用 `tablesFilter` 避免 `drizzle-kit` 误删认证表）：

```ts
import { sql } from 'drizzle-orm';
import {
  pgTable,
  text,
  integer,
  bigint,
  boolean,
  timestamp,
  primaryKey,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// 1. 应用商店：应用主表
export const apps = pgTable('apps', {
  appId: text('app_id').primaryKey(),
  appName: text('app_name'),
  logo: text('logo').notNull().default(''),
  banner: text('banner').notNull().default(''),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// 2. 应用商店：版本发布表
export const appVersions = pgTable(
  'app_versions',
  {
    appId: text('app_id').notNull(),
    versionCode: integer('version_code').notNull(),
    versionName: text('version_name').notNull(),
    updateDescription: text('update_description').notNull().default(''),
    downloadUrl: text('download_url').notNull().default(''),
    forceUpdate: boolean('force_update').notNull().default(false),
    fileSize: bigint('file_size', { mode: 'number' }),
    md5: text('md5'),
    uploadDate: text('upload_date'), // 保持 YYYY-MM-DD 格式兼容客户端
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.appId, t.versionCode] })]
);

// 3. 客户端统计：独立产品表（与商店 apps 解耦）
export const products = pgTable('products', {
  appId: text('app_id').primaryKey(),
  appName: text('app_name'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// 4. 客户端统计：设备明细表（含关键部分唯一索引）
export const devices = pgTable(
  'devices',
  {
    appId: text('app_id').notNull(),
    deviceId: text('device_id').notNull(),
    platform: text('platform').notNull(),
    account: text('account'),
    versionName: text('version_name'),
    versionCode: integer('version_code'),
    osVersion: text('os_version'),
    deviceModel: text('device_model'),
    arch: text('arch'),
    locale: text('locale'),
    channel: text('channel'),
    ip: text('ip'),
    firstSeen: timestamp('first_seen', { withTimezone: true }).notNull(),
    lastSeen: timestamp('last_seen', { withTimezone: true }).notNull(),
    reportCount: integer('report_count').notNull().default(1),
    countedDate: text('counted_date'), // YYYY-MM-DD（Asia/Shanghai）
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.deviceId] }),
    index('idx_devices_seen').on(t.appId, t.lastSeen),
    index('idx_devices_account').on(t.appId, t.account),
    // 核心约束：同一产品下非空账号全局唯一，与 utils/statsDb.js 保持一致
    uniqueIndex('idx_devices_account_unique')
      .on(t.appId, t.account)
      .where(sql`${t.account} IS NOT NULL AND BTRIM(${t.account}) <> ''`),
  ]
);

// 5. 客户端统计：按天/平台/版本聚合表
export const dailyStats = pgTable(
  'daily_stats',
  {
    appId: text('app_id').notNull(),
    date: text('date').notNull(), // YYYY-MM-DD
    platform: text('platform').notNull(),
    versionName: text('version_name').notNull(),
    activeDevices: integer('active_devices').notNull(),
    launches: integer('launches').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.appId, t.date, t.platform, t.versionName] })]
);

// 6. 客户端统计：单设备日活跃启动次数表
export const deviceDaily = pgTable(
  'device_daily',
  {
    appId: text('app_id').notNull(),
    deviceId: text('device_id').notNull(),
    date: text('date').notNull(), // YYYY-MM-DD
    launches: integer('launches').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.deviceId, t.date] }),
    index('idx_device_daily_date').on(t.appId, t.date),
  ]
);

// 7. 客户端统计：排除规则表（设备/账号/IP/版本过滤）
export const statsExclusions = pgTable(
  'stats_exclusions',
  {
    appId: text('app_id').notNull(),
    kind: text('kind').notNull(),
    value: text('value').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.appId, t.kind, t.value] })]
);

// 8. Markdown 文档床元信息表
export const mdFiles = pgTable('md_files', {
  filename: text('filename').primaryKey(),
  originalName: text('original_name').notNull().default(''),
  title: text('title').notNull().default(''),
  size: bigint('size', { mode: 'number' }).notNull().default(0),
  uploadedAt: timestamp('uploaded_at', { withTimezone: true }).notNull().defaultNow(),
});
```

`web/drizzle.config.ts` 关键配置（防止触碰 Better Auth 表）：

```ts
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL! },
  tablesFilter: [
    'apps',
    'app_versions',
    'products',
    'devices',
    'daily_stats',
    'device_daily',
    'stats_exclusions',
    'md_files',
  ],
});
```

### 5.2 SQLite → PostgreSQL 4 项行为对齐细节

1. **布尔与整数类型转换**：SQLite `app_versions.force_update` 为 `0/1`，迁入 PG 后为 `boolean`，API 序列化层返回真实
   `boolean`（与原 `routes/update.js` 格式化后结果完全一致）；`file_size` 与 `md_files.size` 使用
   `bigint({ mode: 'number' })` 避免 >2GB 文件溢出。
2. **账号部分唯一索引与合并逻辑**：原 `utils/statsDb.js` 启动时执行 `dedupeDuplicateAccounts()`，当同一
   `(app_id, account)` 出现多条设备记录时合并 `first_seen`（取最早）、`last_seen`（取最晚）、累加 `report_count` 并合并
   `device_daily.launches`。迁移脚本须在写入 PG 前（或在事务内冲突时）按同等规则合并，再依赖 `idx_devices_account_unique`
   保证后续并发上报不产生重复账号记录。
3. **日期与时区一致性**：所有 `date` / `counted_date` / `upload_date` 字段继续使用 `Asia/Shanghai` 的 `YYYY-MM-DD`
   字符串，与容器 `TZ=Asia/Shanghai` 保持一致；时间戳字段使用 `TIMESTAMPTZ`，接口输出 `.toISOString()`。
4. **事务与并发写锁**：SQLite 原采用同步 `BEGIN IMMEDIATE`；PG 侧通过 `db.transaction(async (tx) => ...)` 结合
   `INSERT ... ON CONFLICT DO UPDATE` 实现无锁高并发统计上报（`/api/stats/report` 并发吞吐大幅高于 SQLite）。

### 5.3 幂等迁移脚本设计：`web/scripts/migrate-sqlite-biz-to-pg.ts`

执行流程（支持重复运行、支持 `--dry-run` 预演）：

1. **只读打开** `data/app.db`（执行前如在生产切流窗口，先短暂切换业务写接口为只读或暂停旧 Express 写入 5 秒，避免迁移中产生增量漂移）。
2. 在导入 `devices` 前，内存执行一次与 `utils/statsDb.js` 等价的按 `(app_id, TRIM(account))` 去重合并，确保 100% 满足 PG
   部分唯一索引。
3. 在单个 PostgreSQL 事务内按顺序批量分块（每批 500 行）执行 `INSERT ... ON CONFLICT DO UPDATE`（幂等覆盖），顺序为：`apps` →
   `app_versions` → `products` → `devices` → `daily_stats` → `device_daily` → `stats_exclusions` → `md_files`。
4. **自动对账校验**：事务提交后逐表对比 SQLite 与 PG 的行数及关键聚合和（`SUM(report_count)`、`SUM(active_devices)`、
   `SUM(launches)`），全部匹配后在 `"auth_app_meta"` 写入 `sqlite_biz_migrated = <ISO 时间>` 并输出对账报告；任意一项不一致则退出非零状态码。

---

## 6. 大文件流式上传与 `STORAGE_DIR` 动静分离方案

### 6.1 为什么必须脱离 Next.js `public/`

Next.js 在 `output: 'standalone'` 构建时会扫描并固化 `public/` 目录路由清单；**运行时动态写入 `public/` 的新文件无法被
Next.js 内置静态服务器可靠提供服务**（常见 404 或缓存失效），且用 Node 进程搬运 100MB APK 下载会占用大量内存与事件循环带宽。

### 6.2 零搬迁存储卷映射与 Nginx 零拷贝直出

**宿主机文件零搬迁**：保持宿主机原有的 4 个目录路径完全不动，仅改变容器内的挂载点：

| 宿主机目录（保持不变） | `dummy-web` 容器挂载点    | `dummy-nginx` 容器挂载点（只读） | 对外 URL 规则                                               |
|:-----------------------|:--------------------------|:---------------------------------|:------------------------------------------------------------|
| `./public/files`       | `/app/storage/files`      | `/app/storage/files:ro`          | `~* ^/files/.+\.(apk\|ipa)$`（不抢占原 `/files/` 目录索引） |
| `./public/app-assets`  | `/app/storage/app-assets` | `/app/storage/app-assets:ro`     | `/app-assets/`                                              |
| `./public/images`      | `/app/storage/images`     | `/app/storage/images:ro`         | `/images/`                                                  |
| `./public/markdowns`   | `/app/storage/markdowns`  | `/app/storage/markdowns:ro`      | `/markdowns/`                                               |

`dummy-nginx` 配置升级示例（替换原反代 Node 的静态资源段）：

```nginx
# 保留原有文件下载站（deploy/nginx/html），不与 APK/IPA 冲突
location /files/ {
    root html;
    autoindex on;
    autoindex_exact_size off;
    autoindex_localtime on;
}

# APK / IPA 直接由 Nginx sendfile 零拷贝输出，彻底释放 Node 带宽
location ~* ^/files/([^/]+\.(?:apk|ipa))$ {
    alias /app/storage/files/$1;
    sendfile on;
    tcp_nopush on;
    add_header Content-Disposition "attachment";
    expires 7d;
}

location /app-assets/ {
    alias /app/storage/app-assets/;
    sendfile on;
    expires 30d;
}

location /images/ {
    alias /app/storage/images/;
    sendfile on;
    expires 30d;
}

location /markdowns/ {
    alias /app/storage/markdowns/;
    sendfile on;
    expires 7d;
}
```

> **Windows 原生部署兼容**：若未来也需支持 `deploy/deploy-win-native.ps1` 免 Docker 模式，只需在 `web/.env` 中配置
> `STORAGE_DIR=../public`，Nginx Windows 配置继续使用相对/本地路径或回退反代 `/api/storage/*` 即可。

### 6.3 100MB APK 流式上传与安全解析

在 `web/src/app/api/update/upload/route.ts`（`export const runtime = 'nodejs'`）中，**禁止调用 `await request.formData()` 将
100MB 整体读入内存**：

1. 通过 `Readable.fromWeb(request.body as ReadableStream)` 接入 `busboy` 解析 `multipart/form-data`。
2. 文件流同时 `pipe` 到 `fs.createWriteStream(tmpPath)` 与 `crypto.createHash('md5')`，**流式边落盘边计算 MD5
   与精确字节数**，峰值内存占用稳定在 `< 20MB`。
3. 落盘完成后，使用无漏洞依赖（`yauzl` 读取 `AndroidManifest.xml` + 轻量二进制 XML 解析，或 `app-info-parser`）解析
   `packageName`、`versionCode`、`versionName`、`appName`；解析失败则立即清理 `tmpPath` 并返回 `400`。
4. 校验路径无穿越（`path.basename` + 仅允许安全文件名字符）后，原子重命名至 `${STORAGE_DIR}/files/<finalName>.apk` 并写入
   PostgreSQL `apps` / `app_versions` 表。
5. Nginx 对应上传路由保持 `client_max_body_size 150m;` 与 `proxy_request_buffering off;`（流式直透给 Next.js）。

---

## 7. 后台定时任务承接（`src/instrumentation.ts`）

当前 Express 在 [app.js](../app.js) 中常驻两项每小时定时任务：

1. `statsDb.runMaintenance()`：按保留天数清理过期设备/日统计记录并合并碎片。
2. `ipHttps.renewIfNeeded()`：检测 Let's Encrypt 短期公网 IP 证书剩余有效期，临期自动通过 ACME HTTP-01 续签并写入
   `deploy/nginx/certs` 与 `deploy/nginx/conf/ssl/ip-https.conf`（随后由 `dummy-nginx` 30 秒轮询自动热重载）。

Next.js App Router 原生支持启动钩子 `web/src/instrumentation.ts`，单容器 `standalone` 模式下可直接承接：

```ts
export async function register() {
  // 仅在 Node.js 服务端运行时注册，跳过 Edge Runtime 与构建阶段
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;

  const globalKey = '__dummyBackgroundJobsStarted';
  if ((globalThis as Record<string, unknown>)[globalKey]) return;
  (globalThis as Record<string, unknown>)[globalKey] = true;

  const { runStatsMaintenance } = await import('@/lib/stats-service');
  const { renewIpHttpsIfNeeded } = await import('@/lib/ip-https');

  const ONE_HOUR = 60 * 60 * 1000;

  // 启动后延迟 30 秒做一次安全检查，之后每小时执行
  setTimeout(() => {
    void runStatsMaintenance().catch((err) => console.error('[cron:stats]', err));
    void renewIpHttpsIfNeeded().catch((err) => console.error('[cron:ip-https]', err));
  }, 30_000).unref();

  setInterval(() => {
    void runStatsMaintenance().catch((err) => console.error('[cron:stats]', err));
    void renewIpHttpsIfNeeded().catch((err) => console.error('[cron:ip-https]', err));
  }, ONE_HOUR).unref();
}
```

> **多副本扩展预留**：若未来扩展为多实例部署，可将 `setInterval` 前置一个 PostgreSQL Advisory Lock（
> `pg_try_advisory_lock(884201)`），确保同一时刻只有一个容器执行续签与清理。

---

## 8. 分阶段里程碑（M1 ~ M5）与 Nginx 渐进切流表

采用 **Strangler Fig（绞杀者模式）**，每个里程碑独立可交付、可验证、可一键回滚，**全程不中断线上服务**。

### 8.1 阶段总览与路由切换矩阵

| 里程碑                            | 核心交付内容                                                                                                                                                                                                     | Nginx 切流至 `dummy_next (:3000)` 的路由                                                                                                      | 仍由 `dummy_node (:5000)` 承接的路由                                                    |
|:----------------------------------|:-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|:----------------------------------------------------------------------------------------------------------------------------------------------|:----------------------------------------------------------------------------------------|
| **M1：工程骨架与认证切流**        | 初始化 `web/`（Next.js + Tailwind + shadcn/ui）、接入 Better Auth + `nextCookies()`、实现 `/login`、`/account`、`/admin/account`、`/device`、`/api/auth/*`、`/api/account/*`、`/api/version`                     | `/_next/`、`/login`、`/account`、`/admin/account`、`/device`、`/api/auth`、`/api/account`、`/api/version`                                     | 业务公开页、其余后台页与业务 API                                                        |
| **M2：业务库迁 PG 与公开 SSR 页** | 上线 Drizzle Schema、运行 `migrate-sqlite-biz-to-pg.ts` 完成 8 张业务表迁 PG、启用 `STORAGE_DIR` + Nginx `alias` 直出、重构公开 SSR 页（`/apps`、`/details`、`/image`、`/md`、`/md/:id`）及只读/更新/图床/MD API | 追加 `/apps`、`/details`、`/image`、`/image.html`、`/md`、`/markdown`、`/api/update`、`/api/image`、`/api/md`；静态上传目录改走 Nginx `alias` | `/admin`（除 account）、`/api/stats`、`/api/users`                                      |
| **M3：统计上报与可视化大盘**      | 重构 `/api/stats/*`（PG 事务 + 账号唯一约束合并）、上线 `/admin/stats`（Recharts 趋势图 + 设备表 + 5 秒可撤销删除 Toast + 密码二次确认弹窗）                                                                     | 追加 `/admin/stats`、`/api/stats`                                                                                                             | `/admin` 首页、`/admin/apps`、`/admin/users`、`/admin/image`、`/admin/md`、`/api/users` |
| **M4：剩余后台管理页全量切换**    | 重构 `/admin` 总览、`/admin/apps`（流式 100MB APK 上传 + 图标/横幅）、`/admin/users`（角色/重置密码/强制下线）、`/admin/image`、`/admin/md` 及 `/api/users/*`；启用 `instrumentation.ts` 定时任务                | 追加 `/admin`（含所有子路由）、`/api/users`；**业务与页面流量 100% 切换至 Next.js**                                                           | 无（旧容器仅冷备观察 3~7 天）                                                           |
| **M5：退役旧栈与归档清理**        | 从 `docker-compose.yml` 移除 `dummy-app`、更新 `deploy/deploy.ps1` 验收脚本、归档 `data/app.db` 为只读冷备、清理旧 Express 路由与 `public/*.html`                                                                | 保持全量指向 `dummy_next`（可精简 `dummy-routes.conf` 合并规则）                                                                              | 已退役                                                                                  |

> **关键注意事项（M2 切换点）**：在 M2 执行 `migrate-sqlite-biz-to-pg.ts` 时，`/api/stats/report` 如尚未切到 Next.js，建议
> **M2 与 M3 紧邻执行**，或在 M2 先只迁 `apps`/`app_versions`/`md_files` 并在 M3 迁统计 5 表（`products`/`devices`/
> `daily_stats`/`device_daily`/`stats_exclusions`），避免同一张表同时存在双写风险。分两批迁移（批 A：应用+MD；批 B：统计 5
> 表）可彻底杜绝双写冲突！

### 8.2 过渡期 Nginx 配置示例（`deploy/nginx/conf/nginx.docker.conf` + `dummy-routes.conf`）

在 `nginx.docker.conf` 中并列声明两个上游：

```nginx
upstream dummy_node {
    server app:5000;
    keepalive 16;
}

upstream dummy_next {
    server web:3000;
    keepalive 32;
}
```

在 `dummy-routes.conf` 中按里程碑逐块切换（以 M1 完成态为例）：

```nginx
# ---------- Next.js 静态构建产物（带内容哈希，永久强缓存） ----------
location /_next/static/ {
    proxy_pass http://dummy_next;
    include    dummy-proxy.conf;
    expires    365d;
    add_header Cache-Control "public, immutable";
}

# ---------- M1 已切流至 Next.js ----------
location /api/auth {
    proxy_pass http://dummy_next;
    include    dummy-proxy.conf;
}
location /api/account {
    proxy_pass http://dummy_next;
    include    dummy-proxy.conf;
}
location = /api/version {
    proxy_pass http://dummy_next;
    include    dummy-proxy.conf;
}
location = /login   { proxy_pass http://dummy_next; include dummy-proxy.conf; }
location = /account { proxy_pass http://dummy_next; include dummy-proxy.conf; }
location = /device  { proxy_pass http://dummy_next; include dummy-proxy.conf; }
location = /admin/account { proxy_pass http://dummy_next; include dummy-proxy.conf; }

# ---------- 尚未切流的路由继续走 Express（M2~M4 依次改为 dummy_next） ----------
location /api   { proxy_pass http://dummy_node; include dummy-proxy.conf; }
location /admin { proxy_pass http://dummy_node; include dummy-proxy.conf; }
```

---

## 9. 容器编排、端到端验收与回滚预案

### 9.1 `web/Dockerfile`（Next.js Standalone 多阶段构建）

```dockerfile
# syntax=docker/dockerfile:1
FROM node:22-alpine AS base
WORKDIR /app/web
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS deps
COPY web/package.json web/package-lock.json ./
RUN npm ci

FROM base AS builder
COPY --from=deps /app/web/node_modules ./node_modules
COPY web/ ./
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV STORAGE_DIR=/app/storage

RUN addgroup -S nodejs && adduser -S nextjs -G nodejs \
    && mkdir -p /app/storage/files /app/storage/app-assets /app/storage/images /app/storage/markdowns \
    && chown -R nextjs:nodejs /app

COPY --from=builder --chown=nextjs:nodejs /app/web/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/web/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/web/public ./public

USER nextjs
EXPOSE 3000
CMD ["node", "server.js"]
```

### 9.2 `docker-compose.yml` 过渡期 vs 最终期对比

**过渡期（M1 ~ M4）**：在现有 `postgres`、`app`、`nginx` 基础上新增 `web` 服务，并让 `nginx` 同时只读挂载宿主机上传目录：

```yaml
  web:
    build:
      context: .
      dockerfile: web/Dockerfile
    image: dummy-web:latest
    container_name: dummy-web
    restart: unless-stopped
    depends_on:
      postgres:
        condition: service_healthy
    env_file:
      - .env
    environment:
      NODE_ENV: production
      TZ: Asia/Shanghai
      PORT: 3000
      HOSTNAME: 0.0.0.0
      STORAGE_DIR: /app/storage
      DATABASE_URL: postgresql://${POSTGRES_USER:-dummy}:${POSTGRES_PASSWORD:-dummy_pg_secret_2026}@postgres:5432/${POSTGRES_DB:-dummy}
    ports:
      - "127.0.0.1:${WEB_PORT:-3000}:3000"
    volumes:
      - ./public/files:/app/storage/files
      - ./public/app-assets:/app/storage/app-assets
      - ./public/images:/app/storage/images
      - ./public/markdowns:/app/storage/markdowns
      - ./deploy/nginx:/app/deploy/nginx
      - ./.git:/app/.git:ro
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/api/version').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
      interval: 15s
      timeout: 5s
      start_period: 20s
      retries: 5
```

`nginx` 容器额外挂载（M2 起启用直出）：

```yaml
    volumes:
      - ./deploy/nginx:/app/deploy/nginx
      - ./public/files:/app/storage/files:ro
      - ./public/app-assets:/app/storage/app-assets:ro
      - ./public/images:/app/storage/images:ro
      - ./public/markdowns:/app/storage/markdowns:ro
```

**最终期（M5）**：移除 `app` 服务、`nginx` 的 `depends_on` 改为仅依赖 `web: service_healthy`，系统恢复 `dummy-pg` +
`dummy-web` + `dummy-nginx` 三容器形态；同时 `deploy/backup-pg.ps1` 一次 `pg_dump` 即可覆盖认证 + 全部业务数据。

### 9.3 端到端验收清单（每里程碑必过项）

- [ ] **Web 认证与多端安全**：
    - 既有管理员与普通用户账号密码直接登录成功（无需重置密码）。
    - 公开注册新账号默认角色为 `member`，不可进入 `/admin`，可正常管理 `/account`。
    - 已有 Passkey 在 `localhost` 与公网 HTTPS 域名下均可免密登录；非安全上下文（局域网纯 HTTP IP）给出清晰提示而非报错崩溃。
    - 局域网 IP（如 `http://192.168.x.x`）与公网 HTTPS 域名访问均无 `403 Invalid origin`。
- [ ] **手机 App / 电脑客户端契约回归**：
    - 复用 `tests/auth.test.js` 对接 Next.js 端口，验证 Bearer Token 登录、会话续期、JWT/JWKS 验签、RFC 8628 设备码授权全流程（含先
      `GET /api/auth/device?user_code=...` 认领再 `POST approve`）。
    - 验证 `/api/update/check`、`/api/update/history`、`/api/stats/report` 请求与响应 JSON 结构与旧版 100% 一致。
- [ ] **大文件与静态资源**：
    - 上传 50~100MB APK 时 `dummy-web` 容器内存峰值 `< 256MB`，MD5 校验准确，`GET /files/<apk>` 由 `dummy-nginx` 200 直出且带
      `Content-Disposition: attachment`。
    - 原有 `/`、`/files/`（非 apk/ipa）、`/texts/`、`/lines/` 静态下载站访问不受任何影响。
- [ ] **业务数据与定时任务**：
    - `migrate-sqlite-biz-to-pg.ts` 8 表行数与聚合值对账 100% 一致，重复执行幂等无报错。
    - `/md/:id` 正确渲染 GFM 表格、GitHub Alerts、KaTeX 公式、代码高亮、Mermaid 图表与明暗主题切换。
    - `/admin/stats` 5 秒撤销删除 Toast、密码二次确认清空、账号唯一约束合并工作正常。
    - `instrumentation.ts` 定时日志正常输出，公网 IP 证书续签后 `dummy-nginx` 30 秒内热重载生效。

### 9.4 秒级回滚预案

1. **路由层秒级回滚（M1 ~ M4 任意时刻）**：将 `deploy/nginx/conf/dummy-routes.conf` 中异常路由的
   `proxy_pass http://dummy_next;` 改回 `proxy_pass http://dummy_node;`，执行：
   ```powershell
   docker compose exec nginx nginx -p /app/deploy/nginx -c conf/nginx.docker.conf -t
   docker compose exec nginx nginx -p /app/deploy/nginx -c conf/nginx.docker.conf -s reload
   ```
   10 秒内切回旧 Express 服务，且由于 Better Auth 共用同一 PG，用户登录态不丢失。
2. **数据库冷备回滚（M2 / M3 迁移窗口）**：
    - 迁移前执行 `.\deploy\backup-pg.ps1` 备份 PostgreSQL，并复制 `data/app.db` 为 `data/app.db.pre-phase2.bak`。
    - 若业务数据迁入 PG 后发现统计或版本异常，切回 `dummy_node` 即可直接读回原 `data/app.db`；若需还原 PG，通过
      `pg_restore` 恢复迁移前快照。
3. **M5 退役后回退**：旧 Express 代码与 `Dockerfile` 在 Git 历史中完整保留，且宿主机上传目录 `./public/*`
   从未改动位置，必要时随时可检出旧提交重新拉起 `dummy-app`。
