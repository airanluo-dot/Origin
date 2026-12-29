# Origin 运维

## 首次启用

适用于交付的完整 Git 仓库或附带 `Origin-2.0.bundle` 的源码压缩包。已上线的实例不需要重复执行。使用仓库所有者已登录的 GitHub CLI、Git 和 Node.js 24，在解压后的 Origin 根目录执行一次。

```sh
node ops/activate.mjs --apply
```

去掉 `--apply` 可只读预检。命令限定仓库 ID 1512305505 和默认分支 `main`，只允许快进。它按需推送源码和工作流、为已有的 `github-pages` 环境增加 `main` 分支规则、将现有 Pages 切换为 GitHub Actions、跟踪实际运行，再校验线上清单和关键路由。不会强推、修改其他项目、取消已有保护或更改计费。需要当前 GitHub 登录有权写入 Origin 的工作流并管理该仓库的 Pages 和部署环境。如果保护规则要求审核，请按现有规则完成审核。命令拒绝覆盖交付后新增的远端更改。

已具备源码与工作流时，也可以仅在 [Pages 设置](https://github.com/airanluo-dot/Origin/settings/pages) 将来源选为 GitHub Actions，核实 [环境设置](https://github.com/airanluo-dot/Origin/settings/environments) 允许 `main`，再在 [Publish Origin](https://github.com/airanluo-dot/Origin/actions/workflows/publish.yml) 使用 Run workflow。

### 保留旧站的待启用状态

如果平台仍返回 `build_type: legacy`，工作流继续读取公开变更并验证候选版本，在摘要中明确标注 **Pages activation required**。部署任务跳过，原站继续由现有分支提供服务。已通过浏览器与数据校验的候选收据放在独立缓存里。内容相同的后续检查不再重复构建候选。切换为 Actions 后，工作流只比对真正线上收据，首次启用会重新核验并部署。发布工作流显示绿色时仍需核对部署步骤和实际页面。

## 日常检查

- 访问 [状态页](https://airanluo-dot.github.io/Origin/status/)。数据更新时间可能长期保持不变。最近成功同步来自采集步骤，最近成功部署来自 GitHub 的部署状态，两者含义不同。
- 若只看到静态快照，可能是浏览器访问 GitHub 公开 API 失败或匿名额度已用完。直接核对 [Actions](https://github.com/airanluo-dot/Origin/actions) 和 [Pages deployments](https://github.com/airanluo-dot/Origin/deployments/github-pages)。
- 日常无需手动触发。例外情况可在发布工作流手动运行一次。勾选 refresh 会重新核实慢速内容，依旧按真实变化决定是否上线。
- 项目不应公开时请先在源头停止公开。下一轮核实成功并部署后撤下对应路由、搜索条目、图谱节点和页面素材。若需排除仍然公开的数据仓库，可在其公开主题中标记 `origin-ignore`。曾公开的 Git 记录、下载、CDN 和浏览器缓存无法由本站彻底远程撤回。

## 自动化边界

1. [发布工作流](../.github/workflows/publish.yml) 只允许 Origin 的默认分支。每小时 UTC 第 23 分钟、主分支推送、手动触发或类型为 `origin-refresh` 的 repository_dispatch 会进入同一个串行队列。正在部署的任务不会被中断，待执行的重复事件由 GitHub 合并。工作流忽略外部载荷内容，始终自行从公开 API 重新采集。
2. 默认依赖轮询。其他仓库的普通推送、Release 或 PR 不会跨仓库自动触发 Origin 的工作流。其他仓库自己的内置令牌也不能直接写入 Origin。持有 Origin 适当权限的既有 GitHub App 可以额外发送 repository_dispatch，普通使用无需安装它。没有在其他项目配置 webhook、令牌或常驻接收器。
3. 采集只读。主流程用内置 GITHUB_TOKEN，身份限于工作流所在仓库。对外部项目只使用公开端点，项目名、循环分页地址和下载链接都经过检查。构建不运行上游项目的代码。缓存只含经过投影的数据，不把请求头、原始账户对象、运行日志、签名 CDN URL 或环境变量发布出去。
4. 只有源码版本或实际内容指纹变化才进入构建、单测、类型检查、浏览器验收和生产部署。每个 UTC 日、必要的历史链接复查及实际变化时允许更新公共数据缓存。无变化时不上传 Pages 产物。GitHub Actions 本身的检查会消耗平台运行时间和 API 调用，公共仓库使用标准托管运行器，受平台免费额度、政策与可用性约束。
5. 发布前两次检查当前主分支头与仓库可见性。部署任务只使用官方 Pages artifact 和 OIDC 权限。Pages 切换后再读取公开的部署收据、状态、索引、图片、Feed 与详情页。可执行 `node --use-env-proxy scripts/live.ts` 复核。人工验收前还应核对预期提交。
6. 当公开清单不完整、采集严重失败、请求配额耗尽且无法完成核验、候选产物校验失败或 Pages 拒绝新部署时，旧版继续服务。个别字段失败时只在当前身份仍确认公开的情况下沿用老资料，标注待刷新。状态页基于实际工作流和上次成功快照显示失败。校验失败不会把候选指纹记为线上成功。若 Pages 已成功接受部署、后续访问因网络或 CDN 延迟失败，工作流会重试核实并标记失败，无法承诺自动回滚已被 Pages 接受的内容。
7. 独立的最小写权限任务只在符合条件时记录上个 UTC 月的真实汇总，另有经过验证的 Dependabot 小范围补丁策略。详见 [可用性与依赖维护](maintenance.md)。官方 Actions 固定到不可变提交，重大升级通过 PR 手工审核。

## 超过三小时无记录

GitHub 明确说明，繁忙时定时运行会延迟甚至丢弃，公开仓库在 60 天没有仓库活动后可能停用定时工作流。月报可提供实际记录，GitHub 没有承诺机器人的此类活动一定能避免停用。按 [恢复说明](maintenance.md) 重新启用并手动运行，检查状态页即可。

可选独立探针 [ops/health-worker.mjs](../ops/health-worker.mjs) 使用标准 Fetch 和模块 Worker 接口。可复制到自选的免费 Worker 运行环境并用已有的 HTTP 监控轮询该地址。每次请求会核实工作流是否启用、最近成功定时运行是否在三小时内、Pages 是否返回 2.0 收据。正常返回 200，异常或无法核实返回 503。无需任何密钥。没有代为注册第三方账户、开启计费或发送通知。免费服务同样有请求限制和中断风险。

## 退回旧站

原 `gh-pages` 分支保持不变。需要临时恢复时，先停用 Publish Origin，确认没有正在发布的运行。再将 Pages 的来源切换为分支 `gh-pages` 根目录，并查看实际部署状态。旧版含当时的公开下载和资料，恢复前应核对这些内容是否仍适宜公开。修复 2.0 后切回 GitHub Actions 并手动触发一次核验。
