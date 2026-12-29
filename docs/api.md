# Origin 开放数据

地址基准为 `https://airanluo-dot.github.io/Origin/`。以下文件是和页面一起生成的公开静态资源，无需令牌。请复用 HTTP 缓存并尊重 GitHub Pages 的使用限制。只有状态页额外查询 GitHub 的公开运行与部署记录。

| 文件 | 内容 |
|---|---|
| [api/v2/projects.json](https://airanluo-dot.github.io/Origin/api/v2/projects.json) | 当前项目，数字 ID、名称、别名、平台、最近活动、正式版与预发行摘要 |
| `api/v2/projects/{slug}.json` | 项目完整结构，含文档路径与提交、公开版本、文件、依赖、标签、工作流、草稿 PR 和临时产物 |
| [api/v2/releases.json](https://airanluo-dot.github.io/Origin/api/v2/releases.json) | 所有公开 Release 按发布时间倒序排列，附有详情页与原文 |
| [api/v2/downloads.json](https://airanluo-dot.github.io/Origin/api/v2/downloads.json) | 按项目、平台与发布通道选择的当前可用文件 |
| [api/v2/activity.json](https://airanluo-dot.github.io/Origin/api/v2/activity.json) | 来源可核对的发布、文档、分支、PR、构建及维护记录 |
| [api/v2/search.json](https://airanluo-dot.github.io/Origin/api/v2/search.json) | 文档、发行说明、版本与章节索引，内部 href 相对站点基准 |
| [api/v2/graph.json](https://airanluo-dot.github.io/Origin/api/v2/graph.json) | 节点、直接关系和共享分组。组关系不能当作项目依赖 |
| [api/v2/status.json](https://airanluo-dot.github.io/Origin/api/v2/status.json) | 建站时的真实静态采集记录与内容指纹。最新运行请查看 [状态](https://airanluo-dot.github.io/Origin/status/) |
| [api/v2/origin.schema.json](https://airanluo-dot.github.io/Origin/api/v2/origin.schema.json) | 可选元数据的 JSON Schema 2020-12。运行时还会做 URL 与可见性核验 |
| [api/v1/projects.json](https://airanluo-dot.github.io/Origin/api/v1/projects.json) | 原站项目目录兼容入口。v1 的 id 为路径别名，长期跟踪使用 v2 数字 ID |
| [rss.xml](https://airanluo-dot.github.io/Origin/rss.xml) · [atom.xml](https://airanluo-dot.github.io/Origin/atom.xml) · [feed.json](https://airanluo-dot.github.io/Origin/feed.json) | 最近 100 项非组件发行，含测试或撤回标识。沿用原有 RSS GUID |
| [origin-deployment.json](https://airanluo-dot.github.io/Origin/origin-deployment.json) | 线上版本收据，含源码 SHA、内容指纹、数字 ID 和仍公开项目的历史地址 |

## 读取示例

```js
const root = 'https://airanluo-dot.github.io/Origin/'
const response = await fetch(new URL('api/v2/projects.json', root))
if (!response.ok) throw new Error('目录暂不可用')
const { projects } = await response.json()
for (const project of projects) {
  console.log(project.id, project.name, project.stable, project.preview, project.api)
}
```

### 约定

- 项目主键 `id` 取自 GitHub repository ID。长期收藏可用 `p/{id}/`。发生改名时按主键继承别名。项目、文档和发行详情的旧路径提供静态重定向，并在 JavaScript 可用时保留查询参数及锚点。GitHub Pages 不提供应用服务器级 301 配置。
- 公开数据版本为 `schema: 2`。时间使用带时区的 ISO 8601，页面以北京时间显示。目录的 `updatedAt` 为本站实际数据变化的采集时刻，项目自身的同名字段来自 GitHub 仓库，`verifiedAt` 为该项目核验时刻。未提供的信息使用 null、空数组或省略的可选字段。
- 发行主键是 GitHub Release ID。正式版以 GitHub 指定的可用正式版优先，版本数字最大值和提交日期均不能替代发行证据。重发后即使标签相同也可有不同 ID。机器客户端应按本次完整列表对账。消失的 Release 不再出现在新快照中，订阅客户端可能保留过去下载的副本。
- 安装包、压缩包、文档、源码、校验文件和更新清单用 `kind` 区分。只有 `available` 为真且当前公开的文件可作为下载链接。CI 文件有独立 `requiresLogin` 和 `expiresAt`，客户端还需用当前时间检查有效期。
- 采集警告见 `stale` 和状态接口。部分失败时，相关项目的某些字段可能来自较早的已确认公开快照。状态页直接读取 GitHub，静态 status.json 不会为了更新时间而每小时重发。
- 完整的类型定义在 [src/lib/model.ts](../src/lib/model.ts)。另见 [发布规则](releases.md) 与 [搜索和图谱](discovery.md)。
