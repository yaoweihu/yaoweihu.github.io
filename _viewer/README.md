# 网站访问统计

GitHub Pages 继续托管静态网站。Cloudflare Worker 负责接收访问请求、验证登录凭证，并从 D1 读取统计。查看页地址为 `https://yaoweihu.github.io/viewer/`，不在导航栏或站点地图中列出。页面本身公开，数据需要密码才能读取。

## 首次启用

1. 准备 Node.js 22.13 或更新版本、npm 和自己的 Cloudflare 账号。确认账号里的 `yaoweihu-viewer` Worker 和同名 D1 数据库可用于本站。脚本会部署到这些名称，复用已有数据库。
2. 在仓库根目录的私人终端执行 `node _viewer/deploy.mjs`，按提示登录。如果账号还没有 workers.dev 子域名，按提示设置。多个账号时可先设置 `CLOUDFLARE_ACCOUNT_ID` 指定目标账号。
3. 脚本会建表，部署 Worker 和定时清理任务，生成两把独立的密钥，并把公开的 Worker 地址写入 `_config.yml`。首次部署时，脚本会生成随机初始密码，写入本机的 `~/.config/yaoweihu-viewer/viewer-password.txt`。请勿把密码或密钥写入网站、仓库或 CI 日志。
4. 检查并提交网站改动（包括更新后的 `_config.yml`），推送至 `master`。仓库的部署工作流会构建 GitHub Pages。脚本本身不会提交或推送网站。
5. 部署完成后，用未启用防跟踪的浏览器访问公开页面，再前往 `/viewer/` 输入密码核对当天记录。选择日期切换明细。当天第一页在标签页可见时每分钟刷新，也可手动刷新。

## 设置或更改密码

在已登录本项目 Cloudflare 账号的私人终端运行 `node _viewer/set-password.mjs`，按提示输入两次新密码。输入不会回显。修改会立即替换 Worker 上的 `VIEWER_TOKEN`，不会把新密码写入文件。全角和半角标点不同，前后空格也会保留。浏览器和设置命令使用同一套 PBKDF2 参数生成登录凭证，凭证和密码一样需要保密。统计查询按来源 IP 限流，超限后请等一分钟再试。

以后更新 Worker 时运行 `node _viewer/deploy.mjs` 会保留已有密码。如需重新生成随机密码，可加 `--rotate-key`。请勿重置 `IP_SECRET`，否则历史访客会被重复计入累计独立 IP。

## 统计口径和隐私

- 启用后的每次网页加载计一次，刷新也计入。无法回填旧记录。脚本只在正式域名运行，跳过查看页、隐私页、404 跳转页，以及设置了 `site_owner=1`、退出统计、DNT 或 GPC 的浏览器。不统计 PDF 等静态文件。禁用 JS、拦截请求或伪造请求都会影响数字。
- 每天按美国芝加哥时间划分。按 IP 分别计算每日和累计独立访客，共用 IP 或更换网络会产生偏差。国家和城市由 Cloudflare 按网络出口估计，缺失时显示破折号。
- 明细仅开放今天和前六个自然日，数据库每天按芝加哥日期删除更早的明细。UTC 05:00 和 06:00 两次任务覆盖夏令时和冬令时。D1 的平台恢复历史与在线表不同，详见 [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)。
- 每日总数和每日独立 IP 数长期保留。为跨周去重，另存一份以 HMAC-SHA256 生成的 IP 摘要集合，不带访问日期、位置或路径。浏览器仅提交静态页面路径，不传查询参数或片段。隐私说明及退出按钮位于 `/privacy/`。
- `viewer_api` 留空并重新发布网站会停用前端采集。清理仍由 Worker 执行。若需完全停用，请单独处理 Cloudflare 中的 Worker、数据库及其保留数据。

## 本地检查

在仓库根目录运行 `node _viewer/worker.test.mjs` 检查授权、跨天与跨周去重、清理和分页。在 `_viewer/` 下运行 `npx --yes wrangler@4.177.0 deploy --dry-run` 检查打包。默认的数据库 ID 仅供本地模拟，部署脚本会另写一份不入库的配置。
