import { workflowEvidence, deploymentEvidence, overdue, nextCheck } from '../lib/health'
import { SOURCE } from '../lib/paths'
const element = (id: string) => document.getElementById(id)!
const root = document.querySelector<HTMLElement>('[data-checked]')!
const format = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})
const date = (time: string) => format.format(new Date(time)).replaceAll('/', '.')
function put(id: string, text: string, url?: string) {
  if (!url) {
    element(id).textContent = text
    return
  }
  const a = document.createElement('a')
  a.href = url
  a.textContent = text
  element(id).replaceChildren(a)
}
function heading(state: string, title: string, note: string) {
  root.dataset.state = state
  put('headline', title)
  put('evidence-mode', note)
}
async function refresh() {
  const [live, deployed] = await Promise.allSettled([workflowEvidence(), deploymentEvidence()])
  if (deployed.status === 'fulfilled' && deployed.value)
    put('deployment', date(deployed.value.at), deployed.value.url)
  else put('deployment', '暂时无法核实 · 查看 GitHub', SOURCE + '/deployments/github-pages')
  if (live.status !== 'fulfilled' || !live.value) {
    heading(
      'partial',
      '暂时无法核实定时运行',
      '以下采集结果来自静态快照。GitHub 公开接口可能限流、不可用，或发布工作流尚未启用。',
    )
    put('next', '未确认 · 计划每小时第 23 分钟')
    put('scheduled', '暂无可核实记录')
    return
  }
  const info = live.value
  const label = {
    running: '正在运行',
    partial: '部分数据待刷新',
    success: '同步成功',
    failed: '上次运行未成功',
    unknown: '未核实采集结果',
  }[info.status]
  put('collection', label + ' · ' + date(info.latest.at), info.latest.url)
  if (info.lastSuccess) put('success', date(info.lastSuccess.at), info.lastSuccess.url)
  const schedule = info.lastScheduled
  if (schedule) put('scheduled', date(schedule.at), schedule.url)
  else put('scheduled', '近期无定时检查记录')
  if (info.failure) put('failure', info.failure.label + ' · ' + date(info.failure.at), info.failure.url)
  else if (info.status === 'partial') put('failure', '部分项目采集未完成 · 查看本轮摘要', info.latest.url)
  else if (info.status === 'success') put('failure', '最近一次运行未报告错误')
  if (info.status === 'failed')
    heading('failed', '上次运行未成功', '请查看工作流记录。当前页面保留最近成功上线的数据。')
  else if (info.activationRequired)
    heading('partial', '等待启用 Pages 自动发布', '原站仍由 gh-pages 分支提供。当前可查看已核验的候选版本。')
  else if (!schedule) heading('partial', '等待定时检查记录', '已找到工作流，近期未找到定时触发的运行。')
  else if (overdue(schedule.at))
    heading(
      'partial',
      '定时检查已逾期',
      '已超过三小时未发现定时检查。请核查 GitHub Actions 的排程和启用状态。',
    )
  else heading(info.status, label, '运行记录来自公开 GitHub Actions 接口。')
  const estimate = schedule ? nextCheck(schedule.at) : null
  if (estimate)
    put('next', date(estimate) + (Date.parse(estimate) <= Date.now() ? ' · 等待触发记录' : '（按排程）'))
  else put('next', '尚未确认排程')
}
void refresh()
