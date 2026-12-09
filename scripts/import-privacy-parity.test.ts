/**
 * 导入隐私门「同构副本」一致性守卫。
 *
 * 前端 `apps/web-overlay/src/lib/import-workbench.ts` 的 `inspectPrivacy`
 * 是隐私门唯一家（home）；服务端
 * `apps/api/src/routes/import-privacy-gate.ts` 的 `isPrivateImportUrl`
 * 是其同构副本——因为前端生产镜像只含 overlay、不能跨包 import，
 * 服务端反向 import overlay 代码也没有先例（见两边文件头的说明）。
 *
 * 复制本身可以接受（仓库对 health-state / ssrf-guard 也是这么做的），
 * 不可接受的是两份**悄悄分叉**：前端放行、服务端拦截（或反过来），
 * 同一条私密链接会在两端得到不同待遇。这里用同一组 URL 矩阵同时喂
 * 给两份实现，要求 `{ blocked, reason }` 逐字段相等。
 *
 * 放在 `scripts/` 而不是 `apps/web-overlay/test/`：该测试要 import
 * 服务端模块，前端镜像测试（`apps/web/test/`）里出现跨包服务端 import
 * 会污染前端 tsc；`scripts/*.test.ts` 同样进根 vitest 套件，且不在
 * 任何一包的 tsc include 里。
 */
import { describe, expect, it } from "vitest";
import { inspectPrivacy } from "../apps/web-overlay/src/lib/import-workbench";
import { isPrivateImportUrl } from "../apps/api/src/routes/import-privacy-gate";

/**
 * 矩阵覆盖 9 类拦截 + 放行口径的关键边界：
 * - 无法解析 / 非网页协议 / 内网本地（含单标签主机、IPv4 私有段、IPv6 ULA）
 * - URL 内嵌账号密码 / 敏感查询参数 / Fragment 凭证 / 后台路径 / 协作文档
 * - 非标准端口（只对 .com/.cn/.org/.net 生效：example.io:8080 必须放行）
 * - 放行：公开站、带 utm 的公开链接、不含凭证的 fragment、标准端口
 */
const URLS = [
  // 1. 无法解析
  "not a url",
  "",
  "://missing-scheme",
  // 2. 非网页协议
  "ftp://example.com/file",
  "javascript:alert(1)",
  // 3. 内网 / 本地地址
  "http://localhost:3000/x",
  "http://127.0.0.1/",
  "http://192.168.1.1/",
  "http://10.0.0.5/",
  "http://172.16.0.1/",
  "http://100.64.0.1/",
  "http://169.254.1.1/",
  "http://router/",
  "http://nas/",
  "http://[::1]/",
  "http://[fd00::1]/",
  "http://example.internal/",
  "http://example.local/",
  "http://example.lan/",
  "http://example.test/",
  // 4. URL 内嵌账号密码
  "https://user:pass@example.com/",
  "https://user@example.com/",
  // 5. 敏感查询参数
  "https://example.com/?token=abc",
  "https://example.com/?api_key=1",
  "https://example.com/?access-key=1",
  "https://example.com/?sid=x",
  "https://example.com/?session=abc&x=1",
  // 6. Fragment 凭证（有 =/: 才拦）
  "https://example.com/#access_token=abc",
  "https://example.com/#token=abc",
  "https://example.com/#section",
  // 7. 后台路径
  "https://example.com/admin",
  "https://example.com/wp-admin/",
  "https://example.com/dashboard/x",
  "https://example.com/account/settings",
  // 8. 协作文档
  "https://docs.google.com/document/d/x",
  "https://drive.google.com/file/d/x",
  "https://www.notion.so/x",
  "https://example.feishu.cn/doc/x",
  // 9. 非标准端口（仅 .com/.cn/.org/.net）
  "https://example.com:8443/x",
  "https://example.com:8080/x",
  "http://example.org:8080/",
  "https://example.cn:9000/",
  // 放行
  "https://example.com/",
  "https://www.bilibili.com/video/BV1xx",
  "http://blog.example.org/post?utm_source=x",
  "https://example.com:443/x",
  "http://example.io:8080/",
  "https://example.com/?q=hello#top",
];

describe("导入隐私门 inspectPrivacy 与 isPrivateImportUrl 逐字段一致", () => {
  it.each(URLS.map((u, i) => [i, u] as const))("URL #%i: %s", (_i, url) => {
    expect(isPrivateImportUrl(url), `server: ${url}`).toEqual(inspectPrivacy(url));
  });

  it("两边对同一 URL 的 blocked 判定永远一致（reason 文案也一致）", () => {
    for (const url of URLS) {
      const a = inspectPrivacy(url);
      const b = isPrivateImportUrl(url);
      expect(b.blocked, url).toBe(a.blocked);
      expect(b.reason, url).toBe(a.reason);
    }
  });
});
