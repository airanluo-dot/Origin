# Origin 2.0 验收与性能

本报告记录 2026-12-29 UTC 的迁移候选。它用于复核实现。当前线上版本请以 [发布收据](https://airanluo-dot.github.io/Origin/origin-deployment.json)、[Actions](https://github.com/airanluo-dot/Origin/actions/workflows/publish.yml) 和实际页面为准。项目变化后数量会自动改变。

## 实际数据

| 项目 | 结果 |
|---|---|
| 旧站 | 120 个线上文件全部与原部署提交逐字节相符，见[迁移清单](evidence/legacy-public.json) |
| GitHub 公开范围 | 7 个自有公开项目，75 份含 README 的公开文档，126 条发行记录 |
| 发布记录 | DropSpace 108 条，NovaClip 11 条，ReviewPlan 4 条，Bonfire 3 条。统计包含预发行、组件和撤回记录 |
| 下载与链接 | 733 个去除停发包后的发行附件和 3 个仓库官网通过检查，[结果](evidence/asset-checks.json)；Origin 另有站点自身入口 |
| 内容差异 | ReviewPlan 的最新正式版为 v0.1.1，较早的 v1.0-build7 有明确停发说明，不提供下载。LifeOS 的开发分支和草稿 PR 与正式版分开 |
| 归档与索引 | 220 个静态 HTML 页面，其中 212 个可索引地址，7 个数字 ID 跳转和 1 个 404 页。878 条检索记录 |
| 完整性 | 12,857 处站内页面、图片、脚本、字体及搜索锚点引用通过，[构建指标](evidence/build.json) |
| 无变化检查 | 对照已验证的本地候选，两次真实 GitHub 同步均判定 unchanged，各 73 次 API 请求，0 份 README 重解析，0 次重复下载链接探测，见[两次记录](evidence/unchanged.json) |

外链可达性来自当次服务器响应，不等于安装包安全审计、签名验证或应用运行测试。任意第三方 README 外链不会携带凭据被采集器遍历。版本页保留 GitHub 来源，项目提供的校验文件和摘要以原始声明为准。

## 自动化与浏览器

- 单元和契约测试覆盖公开发现、分页、ETag、配额、发布时间及通道、组件、安装文件、重发、文档、安全过滤、图谱、索引、上线闸门、月报及补丁审核。运行 `npm test` 与 `npm run check`。
- [隔离验收证据](evidence/lifecycle.json) 记录了 20 个场景，全部通过。其中调用 Astro 14 次，完成 13 份候选的静态校验，执行 12 次隔离发布。故意损坏一次输入，并让一次本地发布指针切换真实失败。两次旧目录哈希都没有改变。详见 [场景与复现](lifecycle.md)。
- 用 Playwright 在 Chromium、WebKit 和 Firefox 检查首页、项目、筛选、发布、图谱、搜索、界面预览、无脚本目录、损坏索引重试与状态降级。另覆盖 320 到 1920 像素、浅深色、键盘、触摸和减少动态。自动无障碍检查使用 axe-core 的 WCAG 2.0/2.1 A、AA 规则。浏览器引擎和设备仿真不能替代 Safari / iOS / macOS 真机和屏幕阅读器人工验收。
- CI 校验使用固定 SHA 的 GitHub 官方 Actions。PR 使用独立合成数据，不接收发布权限。补丁审核和月度汇总通过隔离测试，没有为测试发起真实合并或月报写入。
- 生产页面通过 HTML 结构、静态链接、目录与锚点、图像头、JSON/XML、发布附件 ID、无效及撤回文件、脚本摘要、搜索定位、目录范围和首页压缩体积检查后才可上传。工作流还在上传及正式部署前核对 GitHub 的当前主分支和公开范围。

## GitHub 上的真实运行

[首次运行 52580285559](https://github.com/airanluo-dot/Origin/actions/runs/52580285559) 在 GitHub 的托管环境中使用内置令牌采集 7 个仓库、126 条发行、75 份文档，完成 78 项单测、类型检查、整站校验、10 项 Chromium 检查和 Pages 产物上传。新源码中的 Origin 自述增加了索引章节。GitHub 拒绝了本次部署，原因是当时的 github-pages 环境只允许 gh-pages，main 不在范围内。这条记录不代表上线。后续加入了待启用状态和回归测试，防止配置未变时反复发起部署。

Dependabot 的两个真实大版本提案分别覆盖 [TypeScript 7](https://github.com/airanluo-dot/Origin/pull/1) 与 [Node 类型 26](https://github.com/airanluo-dot/Origin/pull/2)。前者因 Astro 校验器对 TypeScript 的版本要求而未通过安装，后者通过构建但超出补丁范围，低风险审核明确跳过。两个提案都没有被自动合并。

## 性能

Lighthouse 13.9.1、Headless Chromium 156，使用本机压缩静态预览和 Lighthouse 的移动及桌面配置。每种运行三次，分别取指标中位数，[逐轮原始指标](evidence/lighthouse.json) 可供复核。性能分会随共享机器负载、网络和缓存状态变化。

| 首页指标 | 移动端 | 桌面端 |
|---|---:|---:|
| 性能评分 | 91 | 100 |
| 无障碍、最佳实践、SEO | 100 / 100 / 100 | 100 / 100 / 100 |
| 首次内容绘制 | 0.9 秒 | 0.3 秒 |
| 最大内容绘制 | 1.3 秒 | 0.4 秒 |
| 总阻塞时间 | 约 370 毫秒 | 0 毫秒 |
| 累计布局偏移 | 0 | 0 |
| 本轮加载总量 | 约 280 KiB | 约 239 KiB |

首页 HTML 经过 gzip 后不到 9 KiB。搜索索引约 352 KiB、图谱数据约 1.5 KiB，均按需获取。上述数字来自本地候选，不推断公网延迟，也不对未来资料总量做固定保证。

### 复测

在一个终端执行 `npm run build && npm run preview`。另一个终端执行以下命令，安装有 Chrome 或 Chromium 即可。Lighthouse 只用于专项验收，不是网站运行依赖。

```sh
npx --yes lighthouse@13.9.1 http://127.0.0.1:4341/Origin/ --chrome-flags="--headless" --output=json --output-path=mobile.json
npx --yes lighthouse@13.9.1 http://127.0.0.1:4341/Origin/ --preset=desktop --chrome-flags="--headless" --output=json --output-path=desktop.json
```

可用 `npx playwright install chromium webkit firefox` 和 `npx playwright test` 运行三种引擎。Linux 主机可能还需要 Playwright 的系统依赖。

## GitHub 候选的追加复测

[推送触发](https://github.com/airanluo-dot/Origin/actions/runs/52581386938) 与 [手动兜底触发](https://github.com/airanluo-dot/Origin/actions/runs/52583597656) 均完成了七库采集、构建、浏览器验收和官方 Pages 产物上传。因原站仍由部署分支提供服务，两次均明确跳过上线任务。对比两份归档，变化来自 LifeOS 新增的两个临时文件和 ReviewPlan 的最新构建记录，正式版没有改变。第二次重新解析 README 的数量为 0。

下载构建归档后，按 GitHub API 提供的 SHA-256 校验压缩文件。解包并计入官方上传时省略的空 .nojekyll 标志后，逐文件摘要与工作流构建摘要一致。复查 224 个 GitHub 文档、目录和图片地址，218 个直接返回 200，6 个经同仓库目录跳转后返回 200。

调整响应式图片尺寸和轮播触控区域后，使用 [GitHub 托管运行器生成的版本](https://github.com/airanluo-dot/Origin/actions/runs/52581386938) 在本地再次各测试三轮。移动端和桌面端的性能中位数分别为 99 和 100，移动端加载约 215 KiB。见 [候选复测记录](evidence/github-candidate-performance.json)。该次三引擎总共 30 项检查全部通过。
