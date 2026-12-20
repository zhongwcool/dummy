# 功能与管理接口

登录、Passkey、设备码与个人账号自服务见 [multi-client-auth.md](multi-client-auth.md)
。客户端如何上报统计见 [client-stats.md](client-stats.md)。本文只列本仓库提供的页面和管理接口。

`user` 与 `admin` 可管理应用和查看统计。只有 `admin` 可以管理用户、课程和课件。删除用户、删除某产品的全部统计时，请求体要带
`confirmPassword`（当前登录者的密码）。

## 课程与课件

管理员从控制台进入「课程与课件」，默认打开课件管理。

1. 在 `/admin/courses` 右侧上传文件，左侧可搜索、预览、替换、编辑名称、查看关联课程或删除课件。点击「替换」可拖拽或选择新的 HTML
   文件单个原位替换，默认保留原课件名称（如新文件 `<title>` 不同也可勾选同步更新），不影响已发布课程的列表、目录顺序与分享链接。
2. 在 `/admin/courses/list`
   搜索课程或按草稿、已发布筛选。点击「新建课程」打开弹窗，填写名称、简介，提交后进入独立编排页。也可先在课件列表中选中一份或多份课件，添加到已有课程或直接新建。批量添加按选择顺序追加并跳过重复项。
3. 在 `/admin/courses/:id/outline`
   点击「添加课件」打开课件库弹窗，搜索、预览并勾选课件，点击「添加到目录」按勾选顺序加入。取消或关闭弹窗不会改变目录。可拖动或使用箭头排序，也可点击单课的「替换文件」直接原位更新课件内容（不改变目录状态），预览按当前未保存的顺序播放。「保存目录」保留发布状态，「发布」或「下架」同时保存当前编排。多页面编辑同一门课程时，保存过期版本会提示刷新。

- 新建课程为草稿，仅管理员可见。至少添加一个课件后，可在课程列表或编排页发布。发布后可点击「打开授课页」或「复制链接」。链接始终指向已发布的内容，尚未保存的编排仅在后台预览中可见。
- 任何人无需登录即可从 `/courses` 或分享链接进入独立授课页。公开地址使用 8 位短码，例如
  `/courses/k7m2p9qx`，定位到某一课则为 `/courses/k7m2p9qx#a3n8c1wd`。以前发出的 UUID
  地址仍会打开同一门课，并跳转到短地址。页面展示课程标题、简介、目录和当前课件，不显示账号或管理入口。可按目录选课、前后切课或全屏授课。下架后课程转回草稿，公开页和课件地址均返回
  404。
- 点击「标为完成」或勾选目录中的圆圈可记录单课进度，再次点击可撤销。打开课程首页时按当前目录顺序进入第一节未完成的课，全部完成时从第一课复习。指定课件的直达链接优先。切换课件不会自动标记完成。
- 进度按课程和课件编号保存在浏览器的 `localStorage`
  中，不会上传到服务器。同一浏览器配置下访问同一站点的人共享记录，不同设备或浏览器不会同步。清除站点数据会丢失进度。若浏览器禁止存储，标记仅在当前页面有效。
- 支持 UTF-8 编码的单文件 `.html` 或 `.htm`，每份最大 20 MB。课件标题取自文档的 `<title>`，未找到时使用文件名。
- 预览和播放使用隔离的 iframe 与响应头沙箱，允许内联脚本及全屏。图片、字体和音频需内嵌。依赖外部请求或强制使用 localStorage
  的课件可能无法运行。
- 删除课程只移除其目录。删除课件前，需将它从所有引用它的课程（含草稿）中移除并保存。

公开接口均为只读。

- `GET /api/courses` 列出已发布课程，`GET /api/courses/:id` 返回课程详情与有序的 `lessons`。
- `GET /api/courses/:id/lessons/:coursewareId` 播放已发布课程目录内的课件。

下列接口仅限 `admin`。

- `GET /api/courses/manage` 返回所有课程和课件库元信息。
- `POST /api/courses/courseware` 用 multipart 字段 `file` 上传单份课件。管理页支持一次选多份，依次上传。
- `PUT /api/courses/courseware/:coursewareId` 支持仅上传 multipart 字段 `file` 原位替换课件（保留原名称、编号及已发布课程列表不变），或提交
  `title` 修改课件显示名称（最多 120 字），也可同时提交两者。
- `GET /api/courses/courseware/:coursewareId/preview` 预览课件，`DELETE /api/courses/courseware/:coursewareId` 删除未被引用的课件。
- `POST /api/courses` 创建课程，`PUT /api/courses/:id` 整体替换课程信息和目录，`DELETE /api/courses/:id` 删除课程。更新时可携带上次读取的
  `updatedAt`，若课程已被修改则返回 409。

创建与更新使用 JSON 请求体，`coursewareIds` 的数组顺序就是播放顺序。课程名称限 120 字，简介限 1000 字，发布时至少要有一份课件。

```json
{
  "title": "英语入门",
  "description": "互动绘本",
  "published": false,
  "coursewareIds": []
}
```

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

数据在 PostgreSQL，表结构见 [storage.md](storage.md)。已登录按 `appId + account` 一行，未登录按 `deviceId`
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
