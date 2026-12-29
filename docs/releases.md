# 发布、下载与版本协议

## 平时怎样发布

只在对应软件仓库发布 GitHub Release。正式版使用普通公开发行，测试版勾选预发布。需要提供安装包时，将成品和校验清单上传为 Release Assets。仓库内的开发分支、草稿 PR、标签、测试工作流和临时文件各自保留原身份。新项目没有 Release 也能展示。

系统按[公开仓库发现协议](collection.md)核实身份，再分页读取 [Releases](https://docs.github.com/en/rest/releases/releases#list-releases)、[标签](https://docs.github.com/en/rest/repos/repos#list-repository-tags) 和 [Actions 产物](https://docs.github.com/en/rest/actions/artifacts#list-artifacts-for-a-repository)。仓库和发行分别使用 GitHub 数字 ID。旧包替换后，即使文件名相同，资产的新 ID、更新时间、大小或摘要变化也会触发重新核验。

## 哪个版本会显示在首页

| 公开证据                                                      | 分类和处理                                                                                                                                                                |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 未公开的草稿或缺少发布时间                                    | 不生成发行记录，不缓存草稿内容                                                                                                                                            |
| 发行标题或说明开头明确撤回、停止分发、停用                    | 记录为 `withdrawn`，保留来源和撤回提示，移除所有该版资产                                                                                                                  |
| 模型、CUDA 运行时、DLC 等明确的单独组件标签                   | 记录为 `component`，可查历史，排除在主应用的当前下载之外                                                                                                                  |
| Nightly、Canary、dev、snapshot 等明确开发构建                 | 记录为 `development`，单独显示                                                                                                                                            |
| GitHub 预发布、SemVer 预发布字段或明确的 Beta、RC、预览版标识 | 记录为 `preview`，按实际发布时间独立选取                                                                                                                                  |
| 其余已公开的普通 Release                                      | 记录为 `stable`。优先采用 [GitHub Latest](https://docs.github.com/en/rest/releases/releases#get-the-latest-release) 指向且仍属此分类的 ID，缺失时使用最近发布的有效正式版 |
| 只存在 Git 标签                                               | 项目接口 `tagOnly` 单列，链接到 GitHub 标签，不生成发行、安装按钮或发布日期                                                                                               |

排序采用 `published_at`，再用数字 ID 消除同一时刻的顺序歧义。只解析完整的 SemVer，包括 v 前缀、平台前缀、预发布与构建元数据。非标准版本仍保留原标签。例如，版本号重新从 0.1.0 开始时，旧的 1.0 不会仅凭数字较大就盖过新发行。

删除 Release 后，下一份有效且完整的列表会撤下该记录。若保留了标签，它将转为仅标签。相同标签补发时采用新发行 ID 和新资产。同一发行编辑说明或替换资产也会更新。API 缺页、超时、限流和格式错误会走独立降级路径，并标注资料未刷新。正文中仅提及产品的撤销功能或旧版 Beta 不足以认定此版本已撤回或属于测试版。

GitHub 没有统一的“已撤回”字段。文字识别只覆盖明确、常用的表述，不能理解所有自然语言。需要立即停止分发时，请同时在上游删除或取消公开该版，避免仅在长篇说明末尾留一句提示。

## 下载分组与安装证据

1. 来源只取 GitHub 返回的 `browser_download_url`。核对 HTTPS、仓库、标签及文件名，跳过未完成上传、空文件、跨仓库或携带查询凭据的地址。不会猜测包名，或将 GitHub 自动生成的源码归档冒充安装包。
2. 结合文件名、扩展名和对应发行中的明确说明识别 macOS、Windows、Linux、Android、iOS、FreeBSD，保留 arm64、x86_64、x86、armv7、universal 等架构。无法确定时留空。平台别名合并，互相冲突的包不作为首选。不同平台和不同通道独立选择当前版本，同版可并列多个架构。
3. `installer` 为安装包，`portable` 为便携文件，`archive` 为压缩包，`source` 为源码，`document` 为文档，`checksum` 为校验或签名文件，`metadata` 为清单，`other` 为其他资源。未表明用途的 EXE 不一律称为安装程序。
4. 只从该版说明中截取明确的系统要求、安装步骤和注意事项。来源包括 Markdown 标题、列表、平台表格、已知问题及签名警告。缺失时可使用项目自己提供的安装或要求说明。完整内容以该版 GitHub 原文为准。

**链接可达性和安全性应分开判断。** 每轮重新核对 GitHub 公布的资产列表。新版本的当前链接优先实测，普通当前链接结果缓存 24 小时，历史链接分批检查，每轮最多新增 24 项，正常结果缓存 14 天。通过 HEAD 请求追踪受信任的 GitHub 下载 CDN，遇到 404、410 或不支持 HEAD 时用请求单字节范围的 GET 复核。证实缺失的文件停止推荐，3 小时后再试。临时失败沿用既有结果，1 小时后重查。未核实的外部自定义域名保持未知，检查器不会任意抓取第三方网站。

`linkStatus` 与 `homepageStatus` 可能是 `ok`、`moved`、`missing` 或 `unknown`。历史资源可省略正常状态，避免后台检查进度引起重复发布。GitHub 临时重定向的签名参数仅在内存中使用。检查器不下载整包，不验证代码安全性。摘要来自 [GitHub 的资产记录](https://docs.github.com/en/rest/releases/assets)，可在下载后与本地计算结果及上游校验文件对照。

## 机器接口

以下路径相对站点根目录 `https://airanluo-dot.github.io/Origin/`。构建器生成 UTF-8 静态文件，时间使用 ISO 8601。RSS 日期遵循 RSS 格式。v2 项目接口与当前版本数据共享同一份已校验快照。页面地址采用仓库路径与发行 ID，标签包含斜杠时仍可独立访问。

| 路径                               | 内容                                                                                                    |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `api/v2/projects.json`             | 项目目录、稳定身份、源码、官网、状态和两条发行通道                                                      |
| `api/v2/projects/{slug}.json`      | 完整发行、资产、仅有标签、分支、PR、CI 证据、文档来源与版本                                             |
| `api/v2/releases.json`             | 跨项目全量发行摘要，含来源、分类、平台、页面和时间                                                      |
| `api/v2/downloads.json`            | 当前可用下载分组，每组含项目、平台、发行、通道与资产                                                    |
| `api/v2/activity.json`             | 正式发行、预发布、开发、文档、构建等活动证据                                                            |
| `api/v1/projects.json`             | 为旧站保留的 v1 路径和字段投影                                                                          |
| `rss.xml`、`atom.xml`、`feed.json` | 最新 100 条非组件发行。JSON Feed 采用 [1.1 规范](https://www.jsonfeed.org/version/1.1/)，按发行 ID 去重 |

以 `api/v2/projects/{slug}.json` 为例，`project.releases[]` 的主要字段如下表。具体类型以 [model.ts](../src/lib/model.ts) 为准。

| 字段                                                   | 含义                                                                                    |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `id, tag, version, title, url`                         | 上游数字 ID、原始标签、严格解析的 SemVer 或 null、原始标题与公开来源                    |
| `channel, publishedAt, updatedAt, body, withdrawal`    | 通道、发布时间、编辑时间、发行说明及可选撤回依据                                        |
| `platforms, assets`                                    | 已识别的平台列表与该发行资产                                                            |
| `assets[].id, name, size, url, updatedAt, digest`      | 资产 ID、文件名、字节数、原始公开下载链接、更新时间和 GitHub 提供的 SHA-256 摘要或 null |
| `assets[].platform, arch, kind, available, linkStatus` | 平台、架构、分类、是否保留下载入口、可选核验结果                                        |

CI 文件只在 `project.artifacts[]` 中记录。`requiresLogin` 固定为 true，`runUrl` 指向生产它的工作流，`expiresAt` 为 API 的实际到期时间。Pages 归档、已过期及缺少有效期的临时文件不予展示。网页会按到期时间移除入口，已打开的静态 JSON 使用者也应在读取时检查到期时间。GitHub 允许维护者提前删除文件。[下载条件见 GitHub 文档](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)。

## 公开数据核验

下表是 2026 年 12 月 29 日 UTC 的核验结果，用于复现当时的判断。它不会参与项目发现或站点生成。

| 项目                                                                                                                                                   | 已公开发行记录 | 当时的可用版本                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------: | -------------------------------------------------------------------------------------------------------------------------------- |
| [DropSpace](https://github.com/airanluo-dot/DropSpace/releases)                                                                                        |            108 | Windows 正式 v1.3.0，Windows 预发布 v1.4.0-beta.8，macOS 预发布 macos-v0.1.0-beta.2。另有 4 条组件发行和 1 个仅标签记录          |
| [NovaClip](https://github.com/airanluo-dot/NovaClip/releases)                                                                                          |             11 | 正式 v1.0.1，预发布 v1.0.0-beta.9。保留已知问题中的 HTTP 403 说明                                                                |
| [Bonfire](https://github.com/airanluo-dot/Bonfire/releases)                                                                                            |              3 | 只有预发布。v0.1.0-beta.3 同时提供 Windows x64 与 macOS arm64 包                                                                 |
| [ReviewPlan](https://github.com/airanluo-dot/ReviewPlan/releases)                                                                                      |              4 | 正式 v0.1.1，保留旧编号历史。[v1.0-build7](https://github.com/airanluo-dot/ReviewPlan/releases/tag/v1.0-build7) 明确停发，未推荐 |
| [LifeOS](https://github.com/airanluo-dot/LifeOS)、[HOYOPRO](https://github.com/airanluo-dot/HOYOPRO)、[Origin](https://github.com/airanluo-dot/Origin) |              0 | 无公开发行。工作流、开发分支和网页均独立展示                                                                                     |

全量分页读取 126 条发行，其中 14 条正式、107 条预发布、4 条组件、1 条明确停发。当前下载共有 8 个项目、平台与通道组合。分批检查了 733 个互不重复的资产链接和 3 个仓库主页，均可达。最终复查命中 736 项缓存，无额外链接请求。站点补充的 Origin 自链接另行核验。以上结果不保证未来链接一直可用。

运行 `node --import tsx --test tests/release*.test.ts` 可验证版本重置、误标 Beta、草稿、撤回重发、日期顺序、空发行、平台冲突、CI 过期、链接降级与无变化缓存。实现见 [版本分类](../src/lib/release-classification.ts)、[下载分组](../src/lib/releases.ts)、[说明提取](../src/lib/release-instructions.ts) 和 [链接检查](../scripts/links.ts)。
