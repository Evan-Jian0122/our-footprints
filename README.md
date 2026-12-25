# 我们的足迹 · Our Footprints（独立部署版）
保留原始手账 UI、真实世界简化地图、地图选点、旅行照片和故事、共同密码、成员、心愿清单、评论与导出。此版本不依赖 ChatGPT Sites 的 Cloudflare D1/R2、身份或运行时。

## 发布方式
1. GitHub 上创建公开仓库 `our-footprints`。仅提交代码，严禁提交密码、私密照片、旅行数据、配置秘密、data/、.env。
2. GitHub Pages 发布入口页：将 pages/ 中的文件复制到公开发布目录（例如 docs/），在 Settings → Pages 选择 main 分支的 /docs 目录。
3. 使用可持久化存储的独立服务运行本项目的 Node 22.13+/24 服务（可选 Docker）。GitHub Pages 本身无法执行该服务。
4. 配置环境变量：
   - FOOTPRINTS_PASSWORD：共同密码，仅服务端保存
   - FOOTPRINTS_SESSION_KEY：随机至少32字符，使用 `openssl rand -hex 32` 产生
   - PUBLIC_ORIGIN：部署后的 HTTPS 网站源，例如 https://travel.example.com（不含路径）
   - DATA_DIR：持久化卷路径，必须跨重启和部署保留
   - PORT：默认3000；如有代理使用实际端口
5. `npm install && npm run build && npm start`，或通过 Docker 部署，挂载 /app/data。请用 HTTPS 反向代理或托管平台提供的 HTTPS。
6. 确认登录、写入、重启恢复、照片加载、跨设备同步后，再将 pages/config.js 中 journalUrl 设置为新 HTTPS 地址并发布 GitHub Pages。
7. 旧站数据可先通过原手账“备份旅行记录”导出；本版本尚未迁入实际旧站数据，不能直接替代旧站备份。

GitHub Pages 是公开静态入口，密码仅在独立服务域名输入，避免把 private data 和 secrets 暴露到 GitHub。新服务器需要持续运行，且必须持久化磁盘。不承诺任何外部平台永久免费或中国大陆访问稳定。昵称是自填，密码持有人均有读写删除权。请定期备份 data/。地图来自 Natural Earth/QGIS 简化数据，不用于导航或边界判断。
