// VM 本地验证专用（不入库）：本机无系统 Chrome，把 channel 换成 Playwright 自带 chromium。
import base from './playwright.config.ts';

const cfg = base as unknown as { projects?: Array<{ use?: Record<string, unknown> }> };
for (const p of cfg.projects ?? []) {
  if (p.use) delete p.use.channel;
}
export default cfg;
