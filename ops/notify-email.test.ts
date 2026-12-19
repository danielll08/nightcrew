import { strictEqual, ok } from "node:assert";
import { describe, it } from "node:test";
import { createServer, type Server, type Socket } from "node:net";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  loadNotifyConfig,
  buildMessage,
  buildShiftEmail,
  notifyShiftComplete,
  smtpSend,
  type NotifyConfig,
} from "./notify-email.ts";

// a fake SMTP server speaking just enough of the protocol to verify the dialogue honestly
function fakeSmtpServer(capture: { lines: string[]; message: string }): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer((socket: Socket) => {
      const state = { step: "banner", dataMode: false, dataLines: [] as string[] };
      socket.write("220 fake.smtp ESMTP ready\r\n");
      let buf = "";
      socket.on("data", (chunk) => {
        buf += chunk.toString("utf-8");
        let idx: number;
        while ((idx = buf.indexOf("\r\n")) !== -1) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          if (state.dataMode) {
            if (line === ".") {
              state.dataMode = false;
              capture.message = state.dataLines.join("\r\n");
              socket.write("250 2.0.0 OK queued\r\n");
            } else {
              state.dataLines.push(line);
            }
            continue;
          }
          capture.lines.push(line);
          if (line.startsWith("EHLO")) socket.write("250-fake greets you\r\n250 AUTH LOGIN\r\n");
          else if (line === "AUTH LOGIN") socket.write("334 VXNlcm5hbWU6\r\n");
          else if (state.step === "banner") { state.step = "user"; socket.write("334 UGFzc3dvcmQ6\r\n"); }
          else if (state.step === "user") { state.step = "pass"; socket.write("235 2.7.0 Accepted\r\n"); }
          else if (line.startsWith("MAIL FROM")) socket.write("250 2.1.0 OK\r\n");
          else if (line.startsWith("RCPT TO")) socket.write("250 2.1.5 OK\r\n");
          else if (line === "DATA") { state.dataMode = true; socket.write("354 End data with <CR><LF>.<CR><LF>\r\n"); }
          else if (line === "QUIT") { socket.write("221 bye\r\n"); socket.end(); }
        }
      });
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: (server.address() as any).port });
    });
  });
}

describe("notify-email: config", () => {
  it("parses a gmail-style smtps url", () => {
    const c = loadNotifyConfig({ NIGHT_SMTP_URL: "smtps://user@gmail.com:abcd1234@smtp.gmail.com", NIGHT_NOTIFY_TO: "op@example.com" } as any);
    ok(c);
    strictEqual(c!.host, "smtp.gmail.com");
    strictEqual(c!.port, 465);
    strictEqual(c!.user, "user@gmail.com");
    strictEqual(c!.pass, "abcd1234");
    strictEqual(c!.tls, true);
  });

  it("honors an explicit port override in the url", () => {
    const c = loadNotifyConfig({ NIGHT_SMTP_URL: "smtps://u:p@smtp.gmail.com:587", NIGHT_NOTIFY_TO: "x" } as any);
    strictEqual(c!.port, 587);
  });

  it("returns null when unconfigured — degradation is honest, not an error", () => {
    strictEqual(loadNotifyConfig({} as any), null);
    strictEqual(loadNotifyConfig({ NIGHT_SMTP_URL: "smtps://u:p@h" } as any), null);
  });

  it("accepts the decomposed user/pass form, defaulting to gmail over TLS", () => {
    const c = loadNotifyConfig({ NIGHT_SMTP_USER: "me@gmail.com", NIGHT_SMTP_PASS: "pw", NIGHT_NOTIFY_TO: "op@x.com" } as any);
    ok(c);
    strictEqual(c!.host, "smtp.gmail.com");
    strictEqual(c!.port, 465);
    strictEqual(c!.user, "me@gmail.com");
    strictEqual(c!.tls, true);
  });

  it("rejects malformed urls without throwing", () => {
    strictEqual(loadNotifyConfig({ NIGHT_SMTP_URL: "not-a-url", NIGHT_NOTIFY_TO: "x" } as any), null);
    strictEqual(loadNotifyConfig({ NIGHT_SMTP_URL: "smtps://noauth@", NIGHT_NOTIFY_TO: "x" } as any), null);
  });
});

describe("notify-email: message building", () => {
  it("dot-stuffs lines beginning with a dot and normalizes to CRLF", () => {
    const msg = buildMessage("a@b.c", "d@e.f", "subject", "line one\n. line two starts with dot\nline three");
    ok(msg.includes("\r\n.. line two starts with dot\r\n"), "leading dot doubled");
    ok(!msg.includes("\n\n"), "no bare LF pairs outside CRLF");
  });

  it("encodes non-ascii subjects as RFC2047 encoded-words", () => {
    const msg = buildMessage("a@b.c", "d@e.f", "cafe\u0301 night", "body");
    ok(msg.includes("Subject: =?UTF-8?B?"));
  });

  it("keeps ascii subjects verbatim", () => {
    const msg = buildMessage("a@b.c", "d@e.f", "plain subject", "body");
    ok(msg.includes("Subject: plain subject"));
  });
});

describe("notify-email: smtp dialogue over a live socket", () => {
  it("completes the full AUTH LOGIN + DATA exchange against a fake server", async () => {
    const capture = { lines: [] as string[], message: "" };
    const { server, port } = await fakeSmtpServer(capture);
    try {
      const config: NotifyConfig = { host: "127.0.0.1", port, user: "crew@example.com", pass: "secret", to: "op@example.com", tls: false };
      await smtpSend(config, buildMessage(config.user, config.to, "shift done", "hello\nworld"));
      const authLines = capture.lines.filter((l) => /^[A-Za-z0-9+/=]+$/.test(l) && !l.startsWith("AUTH"));
      ok(authLines.length >= 2, "credentials sent as base64");
      strictEqual(Buffer.from(authLines[0], "base64").toString(), "crew@example.com");
      strictEqual(Buffer.from(authLines[1], "base64").toString(), "secret");
      ok(capture.lines.some((l) => l === "MAIL FROM:<crew@example.com>"));
      ok(capture.lines.some((l) => l === "RCPT TO:<op@example.com>"));
      ok(capture.message.includes("Subject: shift done"));
      ok(capture.message.includes("hello\r\nworld"));
    } finally {
      server.close();
    }
  });

  it("rejects honestly when the server refuses authentication", async () => {
    const server = createServer((socket) => {
      socket.write("220 fake\r\n");
      let buf = "";
      socket.on("data", (chunk) => {
        buf += chunk.toString();
        let idx: number;
        while ((idx = buf.indexOf("\r\n")) !== -1) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          if (line.startsWith("EHLO")) socket.write("250 fake\r\n");
          else if (line === "AUTH LOGIN") {
            socket.write("535 5.7.8 auth failed\r\n");
            socket.end();
            return;
          }
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as any).port;
    try {
      const config: NotifyConfig = { host: "127.0.0.1", port, user: "u", pass: "p", to: "t", tls: false };
      await smtpSend(config, buildMessage("u", "t", "s", "b")).then(
        () => { throw new Error("should have rejected"); },
        (e) => ok(String(e.message).includes("535") || String(e.message).includes("auth")),
      );
    } finally {
      server.close();
    }
  });
});

describe("notify-email: shift digest integration", () => {
  function fixtureRuns(): string {
    const dir = mkdtempSync(join(tmpdir(), "notify-test-"));
    writeFileSync(join(dir, "morning-report-2026-12-18.md"), `# Morning Report: Nightshift 2026-12-18

**Elapsed Hours:** 6.5  
**Cycles Completed:** 18  

## What happened overnight
A quiet shift, the gate held.

## Needs your attention
*   **Delegation cap** hit — raise the limit?

## Stats Appendix
*   **Cycles completed:** 18
`);
    return dir;
  }

  it("builds a digest email naming cycles and open escalations", () => {
    const dir = fixtureRuns();
    const email = buildShiftEmail(dir);
    ok(email);
    strictEqual(email!.subject, "nightcrew — shift 2026-12-18 complete: 18 cycles, 1 escalation needs you");
    ok(email!.body.includes("raise the limit"));
    ok(email!.body.includes("runs/human-response-"));
  });

  it("returns null when no morning report exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "notify-empty-"));
    strictEqual(buildShiftEmail(dir), null);
  });

  it("degrades honestly when unconfigured — silence, not an error", async () => {
    const dir = fixtureRuns();
    const r = await notifyShiftComplete(dir, {} as any);
    strictEqual(r.sent, false);
    ok(r.reason!.includes("unconfigured"));
  });

  it("sends through an injected transport when configured", async () => {
    const dir = fixtureRuns();
    let captured = "";
    const fakeSend = async (_config: NotifyConfig, message: string) => { captured = message; };
    const r = await notifyShiftComplete(dir, {
      NIGHT_SMTP_URL: "smtps://u:p@smtp.gmail.com",
      NIGHT_NOTIFY_TO: "op@example.com",
    } as any, fakeSend);
    strictEqual(r.sent, true);
    strictEqual(r.to, "op@example.com");
    ok(captured.includes("Subject:"), "subject header present");
    ok(captured.includes("raise the limit"), "digest body carries the escalation");
  });
});
