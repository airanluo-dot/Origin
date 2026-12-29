# 公开仓库发现与数据协议

日常操作只需在自己的项目中提交代码、维护公开说明或发布 GitHub Release。Origin 会在下一轮成功同步时发现变化。新仓库即使没有 README、图标、许可证或 Release，也可生成项目页。下文的元数据完全可选。

## 发现、身份与退出展示

1. 调用 [公开仓库列表](https://docs.github.com/en/rest/repos/repos#list-repositories-for-a-user) `GET /users/airanluo-dot/repos?type=owner&sort=full_name&direction=asc&per_page=100&page=1`。读取分页响应的 `Link`，在固定的 GitHub API 域名上递增页码。列表缺页、重复 ID 或格式异常会中止本轮发布。采集器不调用已登录账号的 `/user/repos`。
2. 只接受所有者为 `airanluo-dot`、`private === false`、`visibility === "public"` 且未被 GitHub 禁用的仓库。仓库级请求前先按此条件筛选。再用 `GET /repos/{owner}/{repo}` 核对可见性、名称和数字 ID。归档、模板和 fork 分别保留真实标志，展示层可按项目类别筛选。
3. 仓库 ID 是身份主键，项目地址默认使用小写仓库名。历史路径从有效快照和已部署的版本收据恢复。改名保留旧路径，若新仓库复用了另一个仍公开项目的历史名称，新项目路径增加数字 ID。旧品牌资源也只按 ID 匹配。同名新库没有旧项目的 Release、文档或图片继承权。
4. 内容采集结束后再次完整核验公开列表。不再公开、转移归属、已删除或两次名称冲突的项目从当次输出移除，同时清理对应的本轮缓存。仓库详情返回未授权、404、重定向或可见性不符时先隐藏。网络超时且两次公开列表均确认同一身份时，允许保留已验证的旧数据并标注未刷新。重新公开后可再次自动发现。
5. 全局公开列表无法核实时，本轮不生成可发布的快照，保留上次线上版本。GitHub 恢复后下一轮再核验。私有化与静态站撤下之间存在检测和部署时间差。过去已公开的 Git 历史、浏览器、搜索引擎、CDN、下载副本和旧 Actions 缓存无法保证即时或完整撤回。隐藏期间不在当前快照中保存私有项目的旧名称，重新公开时若缺少历史收据，早期别名可能无法恢复。

### 防止误收

- 对不想展示的**公开**仓库，可选设置仓库主题 `origin-ignore`、`origin-exclude` 或 `origin-hidden`。这类标记会在文件请求之前生效。普通软件项目无需设置任何主题。
- 保守排除 `.github`、明显的私有数据、凭据、个人备份、课程资料、讲义、作业及类似名称、主题、说明。具体规则在 [privacy.ts](../scripts/collect/privacy.ts)。路径规则还跳过内部记录、审计、计划、提示词、日志和测试样本等目录。不能仅凭名称可靠判断一切资料用途，敏感内容应始终使用私有仓库。
- 只读取公开默认分支的指定文档、品牌文件名及依赖声明。开发分支只提取公开提交证据，PR 只保留本仓库公开分支的标题、编号、状态和链接。不会克隆项目、执行外部项目代码、拉取课程包、下载 CI 文件、查询其他仓库的私有内容或跟随 README 中的任意链接。
- 采集器只持久化经过白名单投影的字段，过滤公开 API 中意外出现的草稿发行、作者邮箱、原始账户对象、认证头以及常见密钥和签名地址。凭据格式检测无法识别任意没有特征的秘密字符串。公开仓库中请勿提交秘密信息。

## 可选的 origin.json

在项目默认分支根目录放置 `origin.json`，也支持 `.github/origin.json`，两者同时存在时优先使用根目录。文件采用 UTF-8 JSON，最多 64 KiB。[JSON Schema](origin.schema.json) 可以给编辑器提供字段提示和结构校验。可选的 `$schema` 只供编辑器使用，Origin 不会访问该地址。下面是虚构示例，仅用于说明字段。实际项目只填写有公开证据的内容。

```json
{
  "$schema": "https://airanluo-dot.github.io/Origin/api/v2/origin.schema.json",
  "schema": 1,
  "summary": "示例项目的简短定位",
  "introduction": "示例项目的公开使用说明。",
  "platforms": ["macOS", "Windows"],
  "categories": ["文件管理"],
  "features": [
    {
      "title": "目录浏览",
      "description": "在同一窗口查看文件夹。",
      "source": "docs/guide.md#browse"
    }
  ],
  "scenarios": ["整理工作文件"],
  "requirements": ["系统要求见使用指南"],
  "installation": ["按安装指南完成本地安装"],
  "faq": [
    { "question": "如何开始？", "answer": "先阅读快速入门。" }
  ],
  "documentation": [
    { "title": "快速入门", "url": "docs/guide.md" }
  ],
  "related": ["airanluo-dot/ExampleTool"],
  "logo": "assets/logo.png",
  "cover": "assets/cover.webp",
  "screenshots": [
    { "title": "主窗口", "url": "assets/main-window.png" }
  ]
}
```

每个业务字段都可省略。带版本号时目前只接受 `schema: 1`。支持仓库根目录相对路径和公开 HTTPS 地址。相对路径解析到本轮默认分支的确切提交，图片解析到 GitHub Raw，文档解析到 GitHub 文件页面。拒绝 `..`、绝对本机路径、危险协议、带凭据地址及敏感路径。不要将短期签名链接填入元数据。公开的外站文档入口保留标题和链接，采集器不会通读外部网站。

| 字段 | 约束及用途 |
| --- | --- |
| `summary`、`introduction` | 摘要最多 500 字符，介绍最多 4,096 字符 |
| `platforms`、`categories` | 各最多 32 条，声明支持平台和用途 |
| `features` | 最多 32 项，每项含标题与说明，可选 `source`。省略时指向本次元数据文件 |
| `scenarios`、`requirements`、`installation` | 各最多 32 条公开说明 |
| `faq`、`documentation` | 各最多 64 项，分别为问答和带标题的入口 |
| `related` | 最多 64 条项目名称、仓库全名或公开网址。明确关联不自动标记成依赖 |
| `logo`、`cover`、`screenshots` | 图标、宣传图和最多 32 张带标题的截图 |

标题和标签最多 240 字符，单条正文最多 4,096 字符。校验失败会标注元数据未刷新，并在有已核实版本时回用上一份。元数据无权覆盖仓库身份、公开状态、发布时间、正式版本、CI 结果或下载按钮。规范的实际解析逻辑见 [metadata.ts](../scripts/collect/metadata.ts)。

## 信息从哪里来

| 信息 | 证据与处理 |
| --- | --- |
| 项目资料 | 仓库 API 提供说明、主题、官网、主语言、默认分支、许可证、归档等。没有可识别的 SPDX 许可证时不替项目猜测 |
| 发行记录 | 分页读取 [Releases](https://docs.github.com/en/rest/releases/releases#list-releases) 和 Tags。只接受非草稿、已公开发布且地址对应当前仓库的记录。正式版优先采用 `/releases/latest` 所指且经分类为正式版的 ID。被撤回的发行不再提供安装包 |
| 下载 | 采用 GitHub 返回的已上传资产 URL，保留名称、字节数、更新时间和可用的摘要。对已知安装包、便携版、校验文件、文档、源代码和其他内容分类。不会根据文件名拼接不存在的下载地址 |
| 默认分支 | 读取最近 5 条提交。新仓库 `size=0` 或无推送时间、没有既往提交且 GitHub 返回 409 时按空 Git 仓库处理。已有提交的仓库发生冲突会标记未刷新 |
| 开发活动 | 获取同仓库公开分支的开放 PR，保留最近 20 条，显式记录草稿。分页读取分支，优先选择 dev、develop、development、next、nightly、preview、beta 等分支，补充构建和 PR 指向的分支或唯一额外分支。最多检查 5 个分支头，不把提交等同发行 |
| 构建 | 在最近 100 条工作流运行中按名称及配置路径识别构建、验证或 CI。若缺少成功证据，再查询最多 10 个匹配工作流的最新运行和成功运行。排除 Pages 部署、草稿转移、同步、独立扫描等。显式标记分支，只把已完成且成功的运行认作成功证据。自定义工作流名可能无法识别 |
| 测试产物 | 分页获取 [Artifacts](https://docs.github.com/en/rest/actions/artifacts#list-artifacts-for-a-repository)，剔除已过期、到期时间不晚于本轮时间及 Pages 部署中间件。保留运行链接、到期时间和登录要求。用缓存降级也要重新检查到期时间 |
| 依赖 | 只静态解析 `package.json`、`Package.swift`、`Cargo.toml`、`*.csproj`、`pyproject.toml`、`requirements.txt` 的明确声明。每项回链到公开清单。清单不能证明实际安装版本或运行时依赖 |
| Origin 自身 | 只读默认分支根 README、根元数据、根依赖清单和公开版本资料。跳过自身工作流、产物、其他分支、PR、深层文档及生成目录，避免定时同步触发自身更新 |

分类与比较代码见 [releases.ts](../src/lib/releases.ts)、[release-classification.ts](../src/lib/release-classification.ts)、[activity.ts](../scripts/collect/activity.ts)。GitHub 的 `updated_at` 和 `pushed_at` 会受到计数、自动化或非默认分支影响，因此它们不会单独触发重建。页面以实际提交、正式发行、工作流和文档各自的时间为证据。

## 文档、品牌与预算

先锁定默认分支头提交，再通过 Git Trees 和 Git Blobs 接口读取符合规则的普通文件。跳过符号链接、子模块和截断的目录。对 [按路径查询提交](https://docs.github.com/en/rest/commits/commits#list-commits) 使用 `sha=<默认分支提交>&path=<文件路径>&per_page=1`。文档 `url` 标识正在展示的确切文件版本，`changedAt` 和 `changeUrl` 标识上次修改该路径的真实提交时间与证据地址。查不到证据时留空，不使用本轮检查时间代替。

- 默认覆盖根 README 及常见语言变体、FAQ、INSTALL、USAGE、CHANGELOG、快速入门等。还包括 `.github/README.md`、平台目录 README、`docs/` 和 `doc/` 下的公开 Markdown，以及指南、API、参考、安装、架构、开发、发布、语言等常见子目录。
- 根元数据可通过 `documentation` 指定同仓库 `docs/` 或 `doc/` 下的公开 Markdown，优先级高于普通文档。每个路径最多 5 段，明确排除的敏感目录仍不会采集。未识别的路径仅作为公开链接展示。
- 仅识别常见目录中的图标、封面等品牌文件名，并引用公开资源。旧站资源按仓库 ID 附加，失效图片由页面降级。不会生成假截图。
- 每个项目最多扫描 60 个一般子目录，另检查根目录和 `.github`。优先 README 和声明的主要文档，最多 160 份文档，每份最多 384 KiB，合计最多 8 MiB。依赖清单最多 30 份，每份小于 512 KiB。自动选取的品牌文件小于 6 MiB。大规模或非标准目录布局可能只展示部分文档。
- 每次响应最多 24 MiB，每个分页集合最多 100 页，每页 100 条。遇到超出请求上限、缺页或不完整响应不会把截断集合认作完整结果。实现细节见 [docs.ts](../scripts/collect/docs.ts) 与 [client.ts](../scripts/collect/client.ts)。

## 运行、额度与恢复

`npm run sync` 通过 [采集入口](../scripts/collect/index.ts) 生成规范化快照，再检查公开链接，交给构建流程。需要强制重新核实时可使用 `npm run sync -- --refresh`。常规 GitHub Actions 运行只需要当前仓库的内置 `GITHUB_TOKEN`。不需 PAT，也不需在其他项目安装代码或维护事件通知。

- [GITHUB_TOKEN 的授权范围](https://docs.github.com/en/actions/concepts/security/github_token) 限于运行工作流的仓库。跨仓库只读取本来就公开的资源。若 GitHub 明确返回集成权限不足，仅对公开列表或已确认公开的项目尝试一次无凭据 GET。同仓库令牌无法替其他项目写文件、发事件或读取私有仓库。不会把认证头带到第三方域名。
- 根据 [GitHub REST API 速率限制](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)，普通 Actions 内置令牌的主限额通常为每仓库每小时 1,000 次。匿名 API 请求按来源 IP 计，每小时通常只有 60 次。本地纯匿名冷启动可能仅取得部分数据；正式自动化使用 Actions 身份。平台可另施加二级限制。
- 请求使用 [当前受支持的 REST API 版本](https://docs.github.com/en/rest/about-the-rest-api/api-versions) `2026-03-10`。依次核对身份、各项目核心版本、开发证据和文档，采用串行请求，给结束时的公开列表复核预留配额。单次请求超时 18 秒，瞬时错误最多追加 2 次带随机抖动的指数退避。遵守 `Retry-After` 及配额重置头，等待过长或出现持续限流时停止该类请求，下一轮自动再试。
- 按 [GitHub 条件请求规则](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#use-conditional-requests) 缓存 ETag。只有正确认证的 304 响应才明确免计主限额。提交无变化时跳过全文扫描；语言分布按 24 小时刷新，深层文档按周复核，具体文件只在路径或 blob 变化、证据缺失、缓存失效或主动刷新时补采。
- `.origin/collect/http.json` 保存当前仍公开的投影和 ETag。超出 14 天、内容校验失败或解析版本失配的请求缓存失效。`.origin/collect/state.json` 保留上次已校验的快照、摘要和最近完整成功时间。所有本地状态均以临时文件写完后替换，不提交到源码。缓存被平台回收时可以从公开 GitHub 重新采集。
- `success` 表示完整采集，`partial` 表示部分字段沿用旧资料、暂缺或项目已临时隐藏，`failed` 表示公开清单无法核实，禁止发布。局部错误只输出安全摘要，具体分组见项目的 `stale`。只有完整成功返回的空列表才会撤下旧数据。API 403、404、超时及格式错误无法单独证明 Release 被删除。
- 内容指纹排除检查时间、计数和无关仓库时间戳，保留实际可见的版本、链接、文档、状态与证据变化。采集成功和上线成功是两件事，发布决策须与实际已上线的部署收据比较。旧版本继续服务期间，超出有效期的 CI 产物不应作为长期下载入口。

可运行 `node --import tsx --test tests/collect.test.ts` 验证分页、空仓库、改名重用、私有化、草稿回撤、重发、失效缓存、API 故障、增量文档和连续两轮无变化等场景。测试使用隔离的内存 GitHub API，不创建或修改真实仓库。
