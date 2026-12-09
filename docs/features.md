# 功能与管理接口

登录、Passkey、设备码与个人账号自服务见 [multi-client-auth.md](multi-client-auth.md)
。客户端如何上报统计见 [client-stats.md](client-stats.md)。本文只列本仓库提供的页面和管理接口。

角色：`user` 与 `admin` 可上传、删除和看统计；`admin` 才能管理用户。删除用户、删除某产品的全部统计时，请求体要带
`confirmPassword`（当前登录者的密码）。

## 简易图床

- 公开页：`/image`（或 `/image.html`）
- 管理页：`/admin/image`（需登录）
- `POST /api/image/upload`：字段名 `image`
- `GET /api/image/list`：按上传时间倒序
- `DELETE /api/image/:filename`：需 `user` 或 `admin`
- 仅 `jpg/jpeg/png/gif/webp`，单张不超过 `1MB`
- 上传成功返回 `imageUrl`，可直接访问
- 展示：左侧按日期分组，组内按上传时间倒序

## MD 图床

- 公开页：`/md`（或 `/md.html`）
- 预览页：`/md/:id`（GitHub GFM、Alerts、代码高亮、KaTeX、Mermaid、脚注、目录，可切换亮暗主题）
- 管理页：`/admin/md`（需登录）
- `POST /api/md/upload`：字段名 `file`
- `GET /api/md/list`：按上传时间倒序
- `GET /api/md/file/:id`
- `DELETE /api/md/:filename`：需 `user` 或 `admin`
- 仅 `.md / .markdown / .mdown / .mkd`，单文件不超过 `5MB`
- 展示：固定宽度圆角列表，默认按日期分组，组内按上传时间倒序

## 客户端统计

管理页：`/admin/stats`（需登录）。

数据在 `data/app.db`，表结构见 [storage.md](storage.md)。已登录按 `appId + account` 一行，未登录按 `deviceId`
一行。打开次数按自然日写入；心跳（`event=heartbeat`）不计次。明细里可以把 IP 或账号加入排除名单，命中后不再计入日活、打开次数和趋势，列表仍显示。

管理接口需 `user` 或 `admin`：

- `GET /api/stats/products`：产品列表
- `GET /api/stats/:appId/summary`：概览，可加 `?platform=`，含日/周/月打开次数
- `GET /api/stats/:appId/devices`：明细。查询参数 `platform`、`version`、`q`、`page`、`pageSize`；`q` 搜 IP、机型、账号、deviceId
- `GET /api/stats/:appId/devices/:deviceId/daily?days=30`：单设备每日打开次数
- `GET /api/stats/:appId/trend?days=30`：日活与打开次数趋势
- `GET /api/stats/:appId/exclusions`：排除名单
- `POST /api/stats/:appId/exclusions`：加入排除名单，正文 `{ "kind": "ip"|"account", "value": "..." }`
- `DELETE /api/stats/:appId/exclusions?kind=ip&value=...`：移出排除名单
- `PUT /api/stats/:appId`：修改显示名，正文 `{ "appName": "..." }`
- `DELETE /api/stats/:appId`：删除该产品全部统计，正文带 `confirmPassword`

## 用户管理

需 `admin`：

- `GET /api/users`：用户列表（在线设备数、Passkey 数、封禁状态、`canDelete` / `isLastAdmin`）
- `POST /api/users`：创建用户
- `PUT /api/users/:username`：更新资料、角色或封禁。改角色、改密或封禁会立刻踢掉该用户全部会话。不能取消或封禁最后一个管理员
- `POST /api/users/:username/revoke-sessions`：强制该用户全部设备下线
- `DELETE /api/users/:username`：删除用户，正文带 `confirmPassword`
