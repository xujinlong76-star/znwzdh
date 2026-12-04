/**
 * SMTP 真实协议集成测试（上线门槛③ 三形态实测）。
 *
 * 用 node net 起本地 SMTP sink（无新依赖），真实 nodemailer 驱动：
 *  ① 配置指向 sink → verify 通过、sendMail 收到完整原文（令牌链接不脱敏）；
 *  ② 配置指向关闭端口 → verify 失败且文案不含密码；
 *  ③ sink 认证回 535 且回显用户名 → verify 失败且文案不含 user/pass。
 * 全程只连 127.0.0.1 临时端口，不连任何真实外部 SMTP、不使用真实凭据。
 */
import { afterAll, describe, expect, it } from "vitest";
import { createServer, type Server, type Socket } from "node:net";
import { SmtpMailTransport, type SmtpConfig } from "../src/mail.ts";

interface Sink {
  port: number;
  messages: string[];
  close: () => Promise<void>;
}

function startSink(opts: { authFail?: boolean } = {}): Promise<Sink> {
  const messages: string[] = [];
  const server: Server = createServer((socket: Socket) => {
    socket.setEncoding("utf8");
    let buffer = "";
    let inData = false;
    let dataBuf = "";
    socket.write("220 sink.local ESMTP ready\r\n");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      let idx: number;
      while ((idx = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (inData) {
          if (line === ".") {
            messages.push(dataBuf);
            dataBuf = "";
            inData = false;
            socket.write("250 2.0.0 Ok: queued\r\n");
          } else {
            dataBuf += line + "\r\n";
          }
          continue;
        }
        const cmd = line.split(" ")[0]?.toUpperCase() ?? "";
        if (cmd === "EHLO" || cmd === "HELO") {
          socket.write("250-sink.local\r\n250 AUTH PLAIN LOGIN\r\n");
        } else if (cmd === "AUTH") {
          if (opts.authFail) {
            // 模拟服务器回显用户名（真实世界常见）：客户端文案必须脱敏
            socket.write("535 5.7.8 Error: authentication failed for user sink-user@example.com\r\n");
          } else {
            socket.write("235 2.7.0 Authentication successful\r\n");
          }
        } else if (cmd === "MAIL" || cmd === "RCPT" || cmd === "RSET" || cmd === "NOOP") {
          socket.write("250 2.1.0 Ok\r\n");
        } else if (cmd === "DATA") {
          inData = true;
          socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
        } else if (cmd === "QUIT") {
          socket.write("221 2.0.0 Bye\r\n");
          socket.end();
        } else {
          socket.write("250 Ok\r\n");
        }
      }
    });
    socket.on("error", () => {});
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        port,
        messages,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

function cfg(port: number): SmtpConfig {
  return {
    host: "127.0.0.1",
    port,
    secure: false,
    user: "sink-user@example.com",
    pass: "sink-pass-not-real",
    from: "noreply@example.com",
    replyTo: null,
  };
}

describe("SMTP 真实协议集成（本地 sink）", () => {
  const sinks: Sink[] = [];
  afterAll(async () => {
    for (const s of sinks) await s.close();
  });

  it("形态① 配置指向 sink：verify 通过，sendMail 收到完整原文（链接不脱敏）", async () => {
    const sink = await startSink();
    sinks.push(sink);
    const t = new SmtpMailTransport(cfg(sink.port));
    await expect(t.verify()).resolves.toEqual({ ok: true });

    const token = "Ab3xK9mQ2vZ8rT5wY7uJ4hN6sD1fG0pL3aB9cE7dF2gH5";
    const link = `https://example.com/auth/verify-email?token=${token}`;
    const res = await t.sendMail({
      to: "user@example.com",
      subject: "verify",
      text: `请点击：\n${link}`,
    });
    expect(res.ok).toBe(true);
    expect(sink.messages).toHaveLength(1);
    // 真实 SMTP 正文是 quoted-printable：软换行（=\r\n）与 =3D 编码须先解码，
    // 收件端解码后即完整原文；断言解码结果含完整链接且无脱敏占位。
    const decoded = sink.messages[0]!.replace(/=\r\n/g, "").replace(/=3D/g, "=");
    expect(decoded).toContain(link);
    expect(decoded).toContain(token);
    expect(sink.messages[0]).not.toContain("[REDACTED]");
  });

  it("形态② 错误配置（关闭端口）：verify 失败，文案不含密码", async () => {
    const sink = await startSink();
    const deadPort = sink.port;
    await sink.close();
    const t = new SmtpMailTransport(cfg(deadPort));
    const res = await t.verify();
    expect(res.ok).toBe(false);
    expect(res.error).toContain("连接失败");
    expect(res.error).not.toContain("sink-pass-not-real");
    expect(res.error).not.toContain("sink-user@example.com");
  });

  it("形态③ 认证失败（535 回显用户名）：verify 失败，文案不含 user/pass", async () => {
    const sink = await startSink({ authFail: true });
    sinks.push(sink);
    const t = new SmtpMailTransport(cfg(sink.port));
    const res = await t.verify();
    expect(res.ok).toBe(false);
    expect(res.error).toContain("认证失败");
    expect(res.error).not.toContain("sink-user@example.com");
    expect(res.error).not.toContain("sink-pass-not-real");
  });
});
