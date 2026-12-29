# 同步健康记录与依赖维护

日常不必打开 Origin。项目发生变化后，下一轮成功同步会采集公开资料。需要排查时，先看站点的 `status/` 和 [Origin 的 Actions](https://github.com/airanluo-dot/Origin/actions)。网页能访问只说明 Pages 在提供现有内容，仍需检查最近一次成功同步和最近一次实际部署。

## 定时任务没有运行时

1. 打开 [发布工作流](https://github.com/airanluo-dot/Origin/actions/workflows/publish.yml)。检查最新的定时运行是否延迟、失败或被停用。GitHub 使用 UTC，默认在每小时第 23 分钟触发。高负载时可能排队，个别运行可能被丢弃。
2. 如果已停用，在该工作流页面点击 **Enable workflow**。再用 **Run workflow** 选择 `main`，手动核实一次。命令行也可使用下列恢复命令，只需要有权管理 Origin 的 GitHub 登录。

   ```sh
   gh workflow enable publish.yml --repo airanluo-dot/Origin &&
   gh workflow run publish.yml --ref main --repo airanluo-dot/Origin
   ```

3. 查看当次运行摘要。无内容变化时跳过部署是预期行为。若采集、构建或部署失败，应保留当前已上线的站点，核查 API 配额、网络、Actions 权限或 [Pages 配置](https://github.com/airanluo-dot/Origin/settings/pages) 后再尝试。生产站恢复以 Pages 实际返回的部署记录为准。

GitHub [定时事件规则](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule) 明确指出，定时工作流只从默认分支运行。公开仓库连续 60 天无活动，定时工作流会被自动停用。GitHub 没有承诺哪种机器人动作或独立分支上的提交一定可以重置这一计时。下文的月度记录有实际查阅价值，可能缓解长期无活动问题，不能替代独立监控或 GitHub 自身的恢复机制。[官方恢复步骤](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows)。

独立检查器可以只读访问公开的 `GET /repos/airanluo-dot/Origin/actions/workflows/publish.yml` 和相应的 `/runs?event=schedule`。检查工作流的 `state`、最近一次实际成功记录的时间、连续失败次数，并为 GitHub 排队留出时间。仅监测 Pages 的 HTTP 200 会漏掉定时器停用。使用独立服务是可选项，有各自的免费额度、可用性和隐私边界。

## 月度健康记录

[maintenance.ts](../scripts/maintenance.ts) 只用 Node.js 24 原生功能。在一次成功的定时同步之后，单独的维护任务检查上一个完整 UTC 月份。如果那个月有实际运行、记录完整且尚未写过，才会新增一份月报。首次运行前、上月无记录或仍有进行中的任务时不会创建占位提交。

- 目标固定为 `airanluo-dot/Origin` 的 `origin-health` 分支，文件名为 `health.json`。首份记录创建无父提交的独立分支。之后只做非强制的快进更新。旧月份可通过文件的 Git 历史查看。不会改写 `main`、`gh-pages`、其他项目或账号设置。
- 只统计创建时间落在上月、事件为 `schedule` 且目标分支为 `main` 的 [publish.yml 运行记录](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow)。每页 100 条。GitHub 对带筛选条件的单次搜索有 1,000 条上限，超出后按时间分段核对。缺页、重复记录、分支内容异常或写入冲突会阻止覆盖，等待后续成功运行。
- 不保存 GitHub 用户、邮箱、日志、项目资料、提交内容或令牌。只有该维护任务需要读取 Actions 及写入本仓库内容的权限。写入必须由可信的 `publish.yml` 定时事件显式调用 `node scripts/maintenance.ts --write`。不用安装 npm 依赖。
- 写完后同月再次运行只读取已有记录。源码工作流限定在默认分支，Origin 的采集器也跳过自身的其他分支和临时产物。月报不会引起项目发布循环。

| 字段                                                   | 实际含义                                                                                        |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `month`、`window`                                      | UTC 月及左闭右开的取样范围，按工作流创建时间分月                                                |
| `recordedAt`、`source`                                 | 实际汇总时间及原始 GitHub 查询地址                                                              |
| `runs`                                                 | 实际可查的运行总数、成功、失败、取消、超时、跳过与其他结果                                      |
| `successRate`                                          | 成功次数除以可查的运行总数，取值 0 到 1                                                         |
| `hours.inMonth`、`hours.observed`、`hours.withSuccess` | 全月小时数、有运行的独立小时数和有成功记录的独立小时数                                          |
| `lastSuccess`                                          | 本月最后更新的成功运行，含运行 ID、链接、GitHub 给出的开始时间与更新时间。没有成功记录时为 null |

这些数值描述 **GitHub Actions 的可观察运行**。成功运行可以是一次无变化检查。部署成功、站点在线时长与数据完整性应分别查看。首次启用只覆盖部分月份，排队、丢弃、过期、删除或重跑也会影响统计。既往月报不会因以后重跑而追溯修改。

## 哪些补丁能自动合并

[Dependabot 配置](../.github/dependabot.yml) 生成更新 PR，[验证工作流](../.github/workflows/verify.yml) 运行兼容性检查。[补丁工作流](../.github/workflows/patch.yml) 由 `workflow_run` 的完成事件触发，特权任务只读取可信主分支中的 [dependabot.ts](../scripts/dependabot.ts)。它把 PR 文件当作数据分析，不检出 PR 分支，不执行 PR 的脚本，不安装 PR 的包，不读取不可信的工作流产物。

全部条件同时成立才允许尝试合并。

1. 同仓库、同来源的官方 `dependabot[bot]`，更新分支符合 npm 约定，PR 已打开、非草稿、无冲突且可干净合并。必须只有一个 GitHub 已验证签名的 Dependabot 提交，唯一父提交等于最新 `main`。
2. 工作流文件名、ID、分支、尝试次数、PR 编号和提交一致。`Verify Origin` 与唯一的 `Validate production build` 任务均已成功。只有 PR 头提交与验证记录完全一致时才继续。若 GitHub 只给出临时合并提交或工作流无法唯一关联到 PR，则留待人工审核。
3. Git 树仅改变根目录普通文件 `package.json` 和 `package-lock.json`。其他文件、目录、权限和依赖关系完全不变。只允许一项直接开发依赖，白名单为 `prettier`、`@types/markdown-it`、`@types/node`、`@types/sanitize-html`、`@types/semver`。
4. 版本必须是精确的正式三段数字，主版本至少为 1，主版本和次版本不变，补丁号严格上升。锁文件使用 npm v3 格式，除目标的版本、官方地址和完整性摘要外，不允许顺带变更其他包或字段。
5. 对照 npm 官方注册表核实升级前后的包名、版本、下载地址及 SHA-512。拒绝新增脚本、命令、依赖、运行条件、废弃包、第三方下载地址和完整性不一致。核验只读取注册表元数据，GitHub 的凭据不会发往 npm。
6. 发出请求前再次检查 PR 状态与 `main`。通过 [GitHub 合并接口](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request) 提交精确的 `sha`，让 GitHub 阻止 PR 头在核验后被替换。接口没有同时锁定基线提交的参数，最终仍受仓库保护规则约束。

所有生产依赖更新、主次版本更新、多个包的组合更新、GitHub Actions 更新及工作流权限修改都留给维护者。脚本不修改仓库规则、自动合并开关或计费设置。权限不足、保护规则拒绝、数据不全和网络异常时，记录安全的跳过原因，保留原 PR。仓库内置 [GITHUB_TOKEN 的事件限制](https://docs.github.com/en/actions/concepts/security/github_token) 可能阻止合并后再次触发 push 工作流，下一轮计划同步会重新核对源码版本。

## 本地复核

```sh
node scripts/maintenance.ts
node scripts/dependabot.ts
node --test tests/maintenance.test.ts tests/dependabot.test.ts
```

前两条命令默认只读。未安装发布工作流时，月报预览会指出 404。本地没有验证完成事件时，补丁脚本显示跳过。测试使用隔离的模拟 API，覆盖跨年、闰月、分页、重复触发、并发覆盖、签名与身份、额外脚本、锁文件篡改、非官方来源、权限不足和陈旧提交，不写真实仓库。

2026 年 12 月 29 日另用实际的 463 项锁文件及 npm 官方版本元数据做只读检查。模拟从 prettier 3.10.2 更新至 3.10.3，结果为符合条件。该次 GitHub 事件和提交使用隔离样本，未创建或合并真实 PR。实际生产权限与每次合并结果以 Origin 的 Actions 记录为准。
