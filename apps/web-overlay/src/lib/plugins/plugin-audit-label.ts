/**
 * 详情页安全评级角标文案（Wave C 第 8 项）。
 *
 * 分数口径不是「满分就是全维度体检」：scoreBasis 为 static_only 时只跑过
 * 4 项静态清单（未做 AI 审理与外链探活），static_plus_probe 时只含静态沙箱
 * 与外链探活；角标必须把口径写出来，不能让纯 JSON 包的「100 分」看起来
 * 像四维全测。full 时保持原样「N 分安全评级」；口径缺失（旧报告）时同样
 * 保持原样，不替旧数据补口径。
 */

export type AuditScoreBasis = 'full' | 'static_plus_probe' | 'static_only'

export function auditScoreChipLabel(score: number, scoreBasis?: AuditScoreBasis): string {
  if (scoreBasis === 'static_only') return `${score}分 · 仅静态清单`
  if (scoreBasis === 'static_plus_probe') return `${score}分 · 静态+探活`
  return `${score}分安全评级`
}
