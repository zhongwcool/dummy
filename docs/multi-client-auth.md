# 多端登录与鉴权接入规范（Web + 手机 App + 电脑客户端）

本服务使用 **Better Auth + PostgreSQL** 提供统一的身份认证与多端会话管理，同一套后端接口同时服务网页端、Android / iOS 手机
App 与 Windows / macOS 电脑客户端，且所有会话均为服务端受控会话（支持随时远程踢下线、改密或封禁秒级全端失效）。

---

## 一、角色权限模型

公开注册默认开启（可通过 `.env` 的 `AUTH_ALLOW_SIGNUP=false` 关闭）。为确保安全，公开注册的新账号默认授予最低业务权限角色
`member`：

| 角色     | 说明             | 权限范围                                                                                                        |
|:---------|:-----------------|:----------------------------------------------------------------------------------------------------------------|
| `member` | 公开注册默认角色 | 网页 / 手机 App / 电脑端登录、个人资料、改密、绑定/管理 Passkey、管理自己的在线设备、确认电脑端设备码           |
| `guest`  | 受限后台访客     | 含 `member` 全部能力 + 后台只读查看 APP / 图床 / MD（不可上传/删除 APK，不可删除图片/MD，不可看统计）           |
| `user`   | 内部业务运营     | 含 `guest` 全部能力 + 上传/删除 APK 与素材、删除图片/MD、管理客户端统计                                         |
| `admin`  | 系统管理员       | 含 `user` 全部能力 + `/admin/courses` 课程与课件管理、`/admin/users` 用户管理、角色调整、账号封禁、强制全端下线 |

---

## 二、客户端 `User-Agent` 命名建议（强烈推荐）

为了让用户在 `/account`（账号与多端安全）页面清晰区分每一台在线设备，建议手机 App 与电脑客户端在所有登录与业务请求中携带规范的
`User-Agent`：

```text
<AppName>/<Version> (<Platform> <OSVersion>; <DeviceModel>)
```

示例：

- Android App：`DummyApp/2.3.1 (Android 14; Pixel 8)`
- iOS App：`DummyApp/2.3.1 (iOS 17.5; iPhone 15 Pro)`
- Windows 客户端：`DummyDesktop/1.4.0 (Windows 11; x64)`
- macOS 客户端：`DummyDesktop/1.4.0 (macOS 15.0; arm64)`

---

## 三、手机 App 接入规范（Android / iOS）

手机 App 使用 **Bearer 会话 Token** 模式（无需处理浏览器 Cookie）。

### 1. 公开注册

```http
POST {BASE_URL}/api/auth/sign-up/email
Content-Type: application/json
User-Agent: DummyApp/2.3.1 (Android 14; Pixel 8)

{
  "username": "alice",
  "displayUsername": "alice",
  "email": "alice@example.com",
  "name": "Alice",
  "password": "your_strong_password"
}
```

注册成功后即可直接从响应体 `token` 字段或响应头 `set-auth-token` 获取 Bearer Token。

### 2. 登录（支持用户名或邮箱）

- **用户名登录**：
  ```http
  POST {BASE_URL}/api/auth/sign-in/username
  Content-Type: application/json
  User-Agent: DummyApp/2.3.1 (Android 14; Pixel 8)

  {
    "username": "alice",
    "password": "your_strong_password"
  }
  ```
- **邮箱登录**：
  ```http
  POST {BASE_URL}/api/auth/sign-in/email
  Content-Type: application/json
  User-Agent: DummyApp/2.3.1 (Android 14; Pixel 8)

  {
    "email": "alice@example.com",
    "password": "your_strong_password"
  }
  ```

成功返回 `200 OK`：

- 优先从响应头 `set-auth-token` 读取会话 Token（响应 JSON 中的 `token` 字段亦包含该值）。
- **安全存储要求**：Android 必须使用 `EncryptedSharedPreferences` / Android Keystore 存储 Token；iOS 必须使用 Keychain
  存储；禁止明文写入普通 SharedPreferences 或日志。

### 3. 携带 Token 调用业务与账号接口

```http
GET {BASE_URL}/api/account/me
Authorization: Bearer <session_token>
User-Agent: DummyApp/2.3.1 (Android 14; Pixel 8)
```

常用自服务接口（均需 `Authorization: Bearer <token>`）：

- `GET /api/account/me` — 获取当前用户资料、角色与会话信息
- `PUT /api/account/profile` — 修改显示名与邮箱
- `POST /api/account/change-password` — 修改密码（`revokeOtherSessions: true` 可同时踢出其他设备）
- `GET /api/account/sessions` — 列出当前账号在网页/手机/电脑的全部在线设备
- `DELETE /api/account/sessions/:sessionId` — 远程踢出单台设备
- `POST /api/account/sessions/revoke-others` — 一键退出其他所有设备

### 4. 退出登录与 401 处理

- 主动退出时调用：
  ```http
  POST {BASE_URL}/api/auth/sign-out
  Authorization: Bearer <session_token>
  Content-Type: application/json

  {}
  ```
  并立即清除本地 Token，同时按 [client-stats.md](client-stats.md) 补报一次 `event: "launch", account: ""`。
- 任意业务接口返回 `401`（例如用户在网页端把该手机踢下线、管理员改密或封禁）时，清除本地 Token 并引导重新登录。

---

## 四、电脑客户端接入规范（Windows / macOS / Linux / CLI）

电脑客户端支持**两种**登录方式，可按体验偏好任选或同时支持：

### 方式 A：客户端内原生登录框（同手机 App）

直接调用 `POST /api/auth/sign-in/username` 或 `/sign-in/email` 拿 `Bearer` Token，存于 Windows Credential Manager / macOS
Keychain。

### 方式 B：设备码授权登录（RFC 8628，推荐免密 + Passkey 组合体验）

无需在桌面端输入密码，直接拉起系统浏览器并通过用户的 **Passkey（Windows Hello / Touch ID）** 一键确认：

1. **客户端申请设备码**：
   ```http
   POST {BASE_URL}/api/auth/device/code
   Content-Type: application/json
   User-Agent: DummyDesktop/1.4.0 (Windows 11; x64)

   {
     "client_id": "dummy-desktop"
   }
   ```
   返回示例：
   ```json
   {
     "device_code": "...",
     "user_code": "ABCD1234",
     "verification_uri": "http://localhost:5000/device",
     "verification_uri_complete": "http://localhost:5000/device?user_code=ABCD1234",
     "expires_in": 1800,
     "interval": 5
   }
   ```
2. **拉起系统浏览器**：打开 `verification_uri_complete`（或在客户端展示 `user_code` 让用户访问 `/device`）。用户在浏览器中用密码或
   **Windows Hello / Touch ID Passkey** 登录后点击「确认授权登录」。
3. **客户端按 `interval`（秒）轮询换取 Token**：
   ```http
   POST {BASE_URL}/api/auth/device/token
   Content-Type: application/json
   User-Agent: DummyDesktop/1.4.0 (Windows 11; x64)

   {
     "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
     "device_code": "<device_code>",
     "client_id": "dummy-desktop"
   }
   ```
    - 用户未确认前返回 `400` 且 `error: "authorization_pending"`，继续按间隔轮询；
    - 用户拒绝返回 `error: "access_denied"`，过期返回 `error: "expired_token"`；
    - 确认成功后返回 `200 OK` 及 `access_token`（即 Better Auth 会话 Token，后续作为
      `Authorization: Bearer <access_token>` 使用）。

---

## 五、系统 Passkey 通行密钥与 JWKS 验签

### 1. 系统 Passkey（WebAuthn）

- 网页端已在 `/admin`（登录页）、`/account`（账号安全中心）与 `/device`（电脑端设备码确认页）内置官方
  `@better-auth/passkey/client`。
- **访问域名要求**：浏览器 WebAuthn 规范仅允许在 **`http://localhost:<port>`** 或 **`https://<domain>`**
  下调用系统生物识别（Windows Hello / Touch ID / Face ID），不允许通过纯 IP（如 `http://192.168.x.x` 或 `http://127.0.0.1`
  ）注册 Passkey。
- 生产环境上线 HTTPS 域名后，只需在 `.env` 更新：
  ```env
  BETTER_AUTH_URL=https://your-domain.com
  PASSKEY_RP_ID=your-domain.com
  PASSKEY_RP_NAME=Dummy Account Center
  CORS_ORIGINS=https://your-domain.com
  ```

### 2. 跨服务无状态 JWT / JWKS（供未来扩展其他独立后端）

- 获取签名 JWT：`GET {BASE_URL}/api/auth/token`（需携带有效 Cookie 或 Bearer 会话 Token）。
- 获取公钥集：`GET {BASE_URL}/api/auth/jwks`（公开）。其他语言（Go / Python / Rust）的微服务可直接拉取 JWKS 离线验签。

---

## 六、面向 React + Next.js（Phase 2）的零迁移对接说明

本项目已将认证核心抽离至独立的框架无关模块 `lib/auth.js`，后期引入 Next.js App Router 时：

1. 连接同一个 PostgreSQL `DATABASE_URL`（无需任何用户/会话数据迁移）。
2. 在 Next.js 中新建 `app/api/auth/[...all]/route.ts`，将 Express 的 `toNodeHandler(auth)` 替换为：
   ```ts
   import { toNextJsHandler } from "better-auth/next-js";
   export const { GET, POST } = toNextJsHandler(auth);
   ```
3. React 前端直接使用 `better-auth/react` 的 `createAuthClient` + `useSession()` + `@better-auth/passkey/client`，所有已登录网页
   Cookie 与手机/电脑端 `Bearer` Token 无缝保持有效。
