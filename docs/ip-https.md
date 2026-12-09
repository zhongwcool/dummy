# 免费公网 IP HTTPS

内置零依赖的 Let's Encrypt ACME v2 客户端，为公网 IP 申请 `shortlived` 短期证书（约 6 天）。443 端口提供
HTTPS。公网访问 80 时只响应 `/.well-known/acme-challenge/`，其余请求 308 到 HTTPS（保留 POST 请求方法与请求体）。本机和局域网私网地址仍可使用 HTTP。

证书文件写在 `deploy/nginx/certs/`，站点配置写在 `deploy/nginx/conf/ssl/ip-https.conf`。脚本打印「配置成功」只表示证书和配置已经落盘。浏览器能打开
`https://<公网IP>/apps`，还要满足：Nginx 正在监听 443，Node 正在监听 `127.0.0.1:5000`，云安全组放行了 TCP 80 和 443。

浏览器若显示 `ERR_CONNECTION_REFUSED`（拒绝连接），说明 443 上没有进程接受连接。证书已经签发时，先按下面的步骤确认 Nginx
已启动并出现 `LISTENING`。

## 放行端口

云服务器安全组入方向放行 TCP `80` 与 `443`（`0.0.0.0/0`）。HTTP-01 校验走 80，站点访问走 443，两条都要开。不要放行 `5000`；如果以前加过，删除入方向 TCP `5000`。Node 的 5000 只给本机 Nginx 反代。

Windows 上用管理员 PowerShell 执行 `npm run https:setup` 时，脚本会添加本机防火墙入站规则「Dummy HTTPS (TCP-In 443)
」。非管理员运行时这条规则不会自动加上。

## Docker Compose

先确认三个容器已启动（见仓库根目录 [README.md](../README.md) 方式一）。在仓库根目录执行：

```powershell
docker compose exec app npm run https:setup
# 或指定公网 IP
docker compose exec app npm run https:setup -- --ip <公网IP>
```

`dummy-nginx` 每 30 秒检查证书目录并热重载，无需再手工启动 Nginx。

## Windows 原生 / 本机 Nginx

先让 `node app.js`（或 `npm start`）和 `deploy/nginx` 处于运行状态，且本机 80 端口能访问。然后在仓库根目录执行：

```powershell
npm run https:setup
# 或指定公网 IP
npm run https:setup -- --ip <公网IP>
```

结束时若出现「配置校验通过，但未检测到运行中的 Nginx」，在仓库根目录启动：

```powershell
.\deploy\nginx\nginx.exe -p .\deploy\nginx -c conf/nginx.conf
```

Nginx 已经在跑、只是没加载到新的 443 配置时，用同一前缀重载：

```powershell
.\deploy\nginx\nginx.exe -p .\deploy\nginx -c conf/nginx.conf -s reload
```

确认 443 已在监听：

```powershell
netstat -ano | findstr ":443"
```

输出里应有 `LISTENING`。之后访问 `https://<公网IP>/apps`。Nginx 已监听但页面是 502 时，把 Node 拉起来（默认
`127.0.0.1:5000`）。

## 续期与状态

`node app.js` 运行期间每小时检查一次。剩余不足 72 小时会向 Let's Encrypt 续签并重载 Nginx。设置
`DISABLE_IP_HTTPS_RENEW=true` 可关闭自动续期。

```powershell
npm run https:status
npm run https:renew
```
