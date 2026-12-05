import { AlertTriangle, Printer } from 'lucide-react'
import {
  admissionTroubleshootRows,
  isAdmissionTroubleshootVisible,
} from '@/lib/exam-calendar'
import { AdmissionTroubleshootRows } from '@/components/admission-troubleshoot-rows'

/**
 * 准考证打印故障自查卡（436 轮 W1，2026-12-05）：
 * 仅北京时间 2026-12-06 当日渲染，12-07 00:00 自动下线（服务端日期
 * 门控，门控外返回 null、不留空壳）。五处行数据从 EXAMS 节点派生，
 * 链接状态标注按 2026-12-05 18:26 curl 实测写（山东 418 反爬、浙江
 * 根路径 405、四川未核实）；招考办电话 0 处核实，不编造。
 * 样式照抄 print-windows 口径：rounded-2xl border border-border bg-card p-5。
 * 时刻级「截止前 2 小时置顶」走客户端岛（60 秒 tick），见
 * admission-troubleshoot-rows.tsx；服务端页 revalidate 1 小时，
 * 纯服务端渲染会在截止时刻后最多迟 1 小时翻态，故置顶与已截止标
 * 记不在服务端定（国考提醒岛同款做法）。
 */
export function AdmissionTroubleshootCard() {
  if (!isAdmissionTroubleshootVisible()) return null
  const rows = admissionTroubleshootRows()
  if (rows.length === 0) return null
  return (
    <section aria-labelledby="admission-troubleshoot-heading">
      <h2 id="admission-troubleshoot-heading" className="text-lg font-bold text-foreground">
        准考证打印 · 打不出来先自查
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        12 月 6 日五处集中截止，山东 14:15 先到。先点入口直达打印，打不开再按下面四项自查。
      </p>
      <div className="mt-4 rounded-2xl border border-border bg-card p-5">
        <AdmissionTroubleshootRows rows={rows} />
        <div className="mt-5 border-t border-border/60 pt-4">
          <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Printer className="h-4 w-4 shrink-0 text-sky-700 dark:text-sky-400" aria-hidden />
            四项自查：打不出来先逐项试
          </p>
          <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm leading-relaxed text-muted-foreground">
            <li>换浏览器再试：换 Chrome / Edge 再打开打印页；先确认能打开入口页，再点打印。</li>
            <li>PDF 打不开：确认装有 PDF 阅读器；改用「另存为 PDF」后打开再打，别直接在浏览器打印预览里卡住。</li>
            <li>换一台电脑 / 换一台打印机再试：排除本机驱动与网络环境问题。</li>
            <li>
              登录失败：核对账号密码（报名时注册的账号）；用报名平台的「找回密码」入口重置，不要重复注册新账号。
            </li>
          </ol>
        </div>
        <p className="mt-4 flex gap-2 text-sm leading-relaxed text-muted-foreground">
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400"
            aria-hidden
          />
          <span>
            以上办法都试过仍打不出来：先确认是否已到截止时刻；去对应省份公告页查招考办联系方式，或换网络环境后重试。不要轻信非官方「代打印」。
          </span>
        </p>
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          教资面试准考证各省窗口不一，北京 16:00 截止。
        </p>
      </div>
    </section>
  )
}
