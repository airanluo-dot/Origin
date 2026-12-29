# Origin 2.0

A unified showcase of my projects.

[首页](https://airanluo-dot.github.io/Origin/) · [项目](https://airanluo-dot.github.io/Origin/projects/) · [下载](https://airanluo-dot.github.io/Origin/downloads/) · [文档](https://airanluo-dot.github.io/Origin/docs/) · [状态](https://airanluo-dot.github.io/Origin/status/)

Origin 是 Aren Vox 的软件、网站与开源项目发布中心。它从 GitHub 官方公开 API 自动发现项目，生成独立详情页、版本历史、下载、搜索、关系图谱、开发动态和订阅源。使用 Astro、TypeScript、GitHub Actions 与 GitHub Pages。站点无需运行服务器、数据库、付费 API 或常驻电脑。

## 平时怎样更新

继续在自己的项目中开发、更新公开文档、发布 Release 即可。新仓库无需登记，缺少图标、README 或发行记录也能展示。需要额外说明时，可以在对应项目放置可选的 [origin.json](docs/collection.md)。正式版、预发行、单独的 Git 标签、开发分支与临时 CI 产物分别标注。

发布工作流计划在每小时第 23 分钟检查公开项目。默认分支源码变动也会触发检查。内容、文件和源码没有变化时跳过站点构建和部署。GitHub 的定时任务可能延迟或停用，实际记录见 [Actions](https://github.com/airanluo-dot/Origin/actions/workflows/publish.yml)。

## 本地运行

使用 Node.js 24 最新维护版本和 npm。在项目根目录执行以下命令。

```sh
npm ci --ignore-scripts
npm run sync
npm run build
npm run preview
```

打开 `http://127.0.0.1:4341/Origin/`。开发时使用 `npm run dev`。首次生成需要访问 GitHub。匿名 REST API 的每小时配额可能不足以完成冷启动。已登录 GitHub CLI 的开发者可在可信终端使用 `GITHUB_TOKEN="$(gh auth token)" npm run sync`。令牌仅在该进程内使用。线上核心流程使用 GitHub 自动签发的内置令牌。

## 核验和发布

```sh
npm test
npm run check
npx playwright install chromium
npm run e2e
npm run lifecycle -- --browser
```

`npm run build` 包括内容索引、静态构建和站内完整性校验。合成生命周期测试只操作独立临时副本。源码位于 `main`，构建目录 `dist/` 和本地状态 `.origin/` 不提交。保留原有 `gh-pages` 供旧版恢复。上次已发布版本由线上清单核对，失败候选不能标记为已上线。

- [首次启用、状态与恢复](docs/operations.md)
- [公开发现、隐私边界和元数据规范](docs/collection.md)
- [版本、下载与签名证据](docs/releases.md)
- [搜索与图谱](docs/discovery.md)
- [开放 API、RSS、Atom 和 JSON Feed](docs/api.md)
- [定时可靠性与低风险补丁](docs/maintenance.md)
- [原站审计与资源出处](docs/legacy.md)
- [合成验收](docs/lifecycle.md) · [验证与性能报告](docs/verification.md)

公开可见不等于自动获得再分发授权。品牌素材、照片与软件截图请参照 [原始说明](resources/media/brand/NOTICE.txt) 及各自仓库的许可。
