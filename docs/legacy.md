# 原站审计与迁移记录

2026-12-29 UTC 通过 Git 引用、GitHub API、Pages API 和实际 HTTPS 响应核实。检查时没有标签或额外分支，两个分支各有一个独立提交。

| 检查对象 | 结果 |
|---|---|
| [main 原始提交](https://github.com/airanluo-dot/Origin/tree/109b70f4b9953b757796c0db4227aa7d0fb0a2ba) | 默认分支，只有 README.md |
| [gh-pages 原始提交](https://github.com/airanluo-dot/Origin/tree/3280e0340fc7c77f7f6989e54941b1d7e30ed0bc) | HTML、_astro 哈希资源、品牌图、预览、订阅、旧 API、.nojekyll 和部署清单 |
| Pages | build_type 为 legacy，发布来源 gh-pages 根目录，无自定义域名，启用 HTTPS 和自定义 404 |
| [历史部署](https://github.com/airanluo-dot/Origin/actions/runs/52027035478) | 来自 gh-pages 的 Pages 构建成功，部署成功状态记录于 2026-12-26T23:47:33Z |
| 线上文件 | 除 .nojekyll 这个部署标志外，120 个公开文件逐一获取并进行字节比对，全部与该提交一致 |
| 源码线索 | 原站 origin-deployment.json 记录源码 4f0cd5df96a5853e4bdbe689f44f201cc7394f65。Origin 提交接口返回 HTTP 422，未在现有分支中找到该源码 |

## 保留范围

旧 HTML 只用来核对网址、界面和品牌归属。没有将编译后的 JS、哈希 CSS、整站 HTML 或旧版本清单用作新站源码。导航、图库、筛选、主题和页面全部由可维护的 Astro 与 TypeScript 重新实现。

- 保留原有 `/Origin/` 前缀、`projects/`、原六个项目的路径、`downloads/`、`updates/`、`about/` 和 `404.html`。原来仅引向项目官网的三个项目也获得本站详情页，并保留官网按钮。
- 沿用 `api/v1/projects.json`、`rss.xml`、`sitemap.xml` 及 `origin-deployment.json` 的入口。v2 收据将可比较的内容指纹与来源提交分开。旧站内部带哈希的编译文件名无稳定链接约定。
- 从上述部署提交原样取回 `art/`、`brand/`、`native/`、`previews/`、`og/`，包括原始许可。另从 ReviewPlan 的可见 SVG 提取分支装饰，清除编译器作用域标记，保留原始路径和配色。截图表示原站记录的示例或历史状态，不作为新版本验收承诺。
- [heritage.json](../resources/heritage.json) 是一次性迁移的公开编辑资料，按不可变仓库 ID 关联原始核对来源。新项目不需要添加到这里。这个文件不能生成项目、决定版本或补造下载地址。已退出公开范围的项目不会被此文件重新选入。
- 旧站材料在 Git 历史中仍可见。将来撤销项目的公开状态不能远程抹去历史提交、搜索引擎索引或第三方保存的副本。旧站有独立的原始提交，恢复方式见 [运维说明](operations.md)。
