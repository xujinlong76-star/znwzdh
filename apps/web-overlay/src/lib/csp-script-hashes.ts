/**
 * 首屏预绘脚本的 CSP sha256 哈希白名单（nonce 档 script-src 用）。
 *
 * 为什么用哈希而不是 nonce：预绘脚本必须在静态壳里、样式表之前同步
 * 执行（防主题/密度/字号闪烁），而 nonce 每请求唯一、只能由动态渲染
 * 注入——根布局读 headers() 会让全部路由在 Cache Components 下被判
 * blocking 预渲染（2026-12-07 隔离栈实测 /_not-found 生成失败）。
 * 预绘脚本内容是编译期常量（主题脚本只有 light/dark/system 三个
 * 变体），哈希放行与静态壳天然兼容；每请求 nonce 只留给真正动态的
 * 脚本（GA、Next 框架脚本、srcdoc 沙盒 harness）。
 *
 * 维护纪律：改任何预绘脚本字符串（theme-bootstrap / density-bootstrap
 * / font-size / elder-mode / high-contrast / plugin-shield-script /
 * html-lang-prepaint / visual-style）
 * 必须同步更新这里的哈希；test/csp-policy.test.ts 会从源码常量复算
 * 并逐项比对，漏改先红、不会静默放行错位。
 *
 * 哈希口径：对 dangerouslySetInnerHTML 输出的脚本字节做 SHA-256 后
 * base64（CSP 'sha256-…' 标准形态），不含 <script> 标签本身。
 */
export const PREPAINT_SCRIPT_HASHES: readonly string[] = [
  // buildThemePrepaintScript('light')
  'sha256-kZbuA3uzKzHyEYye5sAQaFJ/2UYQG0sawX/x+PwXv9s=',
  // buildThemePrepaintScript('dark')
  'sha256-vMehup/BrBHjJo2miK44vEvELJQTQ/BacjABqKPmDrM=',
  // buildThemePrepaintScript('system')
  'sha256-cNaI/Qd6BJRQvl0WhVmLXU9XF7JOvYUQ/cP5kb9PS+Q=',
  // DENSITY_PREPAINT_SCRIPT
  'sha256-vfCjHQmVl+9TG6MumxUZ7daBf/HjWRN/nhpME8Sn/lU=',
  // FONT_SIZE_PREPAINT_SCRIPT
  'sha256-/Lya/IBOK5vgffmH6hxKRBHsExhRquXl4pYtx/pkA1g=',
  // ELDER_MODE_PREPAINT_SCRIPT
  'sha256-wAkr4USH/KVsk2YSnau54Fl20MFjN5Tn+nC41yaEPco=',
  // HIGH_CONTRAST_PREPAINT_SCRIPT
  'sha256-qnD1ivQuyGkvvHP8gDgFUoTMIrbW8UDtnG742o7jXMk=',
  // PLUGIN_SHIELD_SCRIPT
  'sha256-elisDVHwJcrkhFrNCoHAT9PObB5Nd/hbT7BByjTHBZs=',
  // HTML_LANG_PREPAINT_SCRIPT
  'sha256-HyolJL1MtFk6HoFVhP0a9+nAcfBs/PUKVQnpGuTP+2A=',
  // VISUAL_STYLE_PREPAINT_SCRIPT
  'sha256-n5Kpl5mzdb4BdSh2jl94FsFhsvN8pKu8UFeCkT7frYA=',
]
