# 扎金花多人实牌筹码房 · 部署指南

本项目基于**零第三方依赖的 Node.js**（HTTP + SSE 实时推送），无需数据库，无需安装依赖，既可直接本地/局域网运行，也可一键部署到任意公网云平台。

---

## 方式一：本地或同 Wi-Fi 局域网直接运行（最快）

前提：已安装 Node.js 18+。

```bash
node server.js
```

启动后终端会打印本机地址与局域网 IP，例如：
- 本机打开：`http://localhost:8765`
- 同 Wi-Fi 手机打开：`http://192.168.x.x:8765`

---

## 方式二：免费/一键公网部署（Render / Railway / Zeabur）

将本目录代码上传到你的 GitHub 仓库后，任选以下平台即可获得免费 HTTPS 公网网址：

### A. Render（已内置 `render.yaml`）
1. 登录 [Render](https://render.com) -> 点击 **New +** -> **Blueprint**（或 **Web Service**）。
2. 选择你的 GitHub 仓库；如用 Blueprint 会自动读取 [render.yaml](render.yaml)。
3. 如手动选 Web Service：
   - **Runtime**: `Node`
   - **Build Command**: 留空
   - **Start Command**: `node server.js`
   - **Health Check Path**: `/health`
4. 部署完成后会得到类似 `https://zhajinhua-chip-room.onrender.com` 的公网地址，发给微信好友即可点开进房。

### B. Railway / Zeabur / Fly.io
- 项目已内置 `package.json` 和 `Dockerfile`，直接导入 GitHub 仓库即可自动识别并构建运行（会自动读取环境变量 `PORT`）。

---

## 方式三：自有云服务器部署（阿里云 / 腾讯云 / 任意 Linux VPS）

### 使用 Docker（推荐）
```bash
docker build -t zhajinhua-room .
docker run -d --name zhajinhua-room --restart unless-stopped -p 8765:8765 zhajinhua-room
```

### 或直接用 Node + PM2
```bash
npm i -g pm2
pm2 start server.js --name zhajinhua-room
pm2 save
```

### Nginx 反向代理（重要：开启 SSE 实时推送配置）
如通过 Nginx 绑定域名和 HTTPS，请务必关闭 `proxy_buffering` 以确保实时同步无延迟：

```nginx
server {
    listen 80;
    server_name your-domain.com;

    location / {
        proxy_pass http://127.0.0.1:8765;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header Connection '';
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
    }
}
```

> 提示：房间数据保存在服务器内存中，超过 6 小时无活动会自动清理。适合朋友聚会开房记筹码，无需维护数据库；若部署多实例，请固定单实例（1 replica）以确保房间状态一致。
