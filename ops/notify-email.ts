import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { connect as netConnect, type Socket } from "node:net";
import { pathToFileURL } from "node:url";
import { latestMorningReport, buildEscalations, loadResponses } from "./inbox-server.ts";

export interface NotifyConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  to: string;
  tls: boolean;
}

export interface NotifyResult {
  sent: boolean;
  reason?: string;
  to?: string;
}

// NIGHT_SMTP_URL=smtps://user:app-password@smtp.gmail.com  (or smtp:// for plain, port 25/587-style)
// NIGHT_NOTIFY_TO=operator@example.com
export function loadNotifyConfig(env: NodeJS.ProcessEnv = process.env): NotifyConfig | null {
  const to = env.NIGHT_NOTIFY_TO;
  // decomposed form: NIGHT_SMTP_USER + NIGHT_SMTP_PASS (+ optional NIGHT_SMTP_HOST/PORT) — gmail by default
  if (!env.NIGHT_SMTP_URL && env.NIGHT_SMTP_USER && env.NIGHT_SMTP_PASS && to) {
    return {
      host: env.NIGHT_SMTP_HOST || "smtp.gmail.com",
      port: env.NIGHT_SMTP_PORT ? Number.parseInt(env.NIGHT_SMTP_PORT, 10) : 465,
      user: env.NIGHT_SMTP_USER,
      pass: env.NIGHT_SMTP_PASS,
      to,
      tls: true,
    };
  }
  const url = env.NIGHT_SMTP_URL;
  if (!url || !to) return null;
  try {
    const tls = url.startsWith("smtps://");
    const plain = url.startsWith("smtp://");
    if (!tls && !plain) return null;
    const rest = url.replace(/^smtps?:\/\//, "");
    const at = rest.lastIndexOf("@");
    if (at === -1) return null;
    const [user, pass] = rest.slice(0, at).split(":", 2);
    const hostPort = rest.slice(at + 1);
    const [host, portStr] = hostPort.split(":", 2);
    if (!host || !user || !pass) return null;
    return { host, port: portStr ? Number.parseInt(portStr, 10) : tls ? 465 : 25, user, pass, to, tls };
  } catch {
    return null;
  }
}

// ---------- minimal SMTP client: EHLO, AUTH LOGIN, one plain-text message ----------
// hand-rolled deliberately — the repo ships zero runtime dependencies beyond Omega,
// and this protocol surface is small enough to audit in one read.

function dotStuff(body: string): string {
  // RFC 5321 §4.5.2: lines beginning with '.' get an extra dot; normalize to CRLF
  return body
    .replace(/\r?\n/g, "\r\n")
    .split("\r\n")
    .map((line) => (line.startsWith(".") ? "." + line : line))
    .join("\r\n");
}

function encodeHeader(value: string): string {
  // RFC 2047 encoded-word for non-ASCII subjects
  return /[^\x20-\x7e]/.test(value) ? `=?UTF-8?B?${Buffer.from(value, "utf-8").toString("base64")}?=` : value;
}

export function buildMessage(from: string, to: string, subject: string, body: string): string {
  const lines = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    dotStuff(body),
  ];
  return lines.join("\r\n");
}

class SmtpDialogue {
  private socket: TLSSocket | Socket;
  private buffer = "";
  private lines: string[] = [];
  private waiters: Array<(line: string) => void> = [];

  constructor(socket: TLSSocket | Socket) {
    this.socket = socket;
    socket.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString("utf-8");
      let idx: number;
      while ((idx = this.buffer.indexOf("\r\n")) !== -1) {
        const line = this.buffer.slice(0, idx);
        this.buffer = this.buffer.slice(idx + 2);
        const waiter = this.waiters.shift();
        if (waiter) waiter(line);
        else this.lines.push(line);
      }
    });
  }

  private nextLine(): Promise<string> {
    const buffered = this.lines.shift();
    if (buffered !== undefined) return Promise.resolve(buffered);
    return new Promise((resolve, reject) => {
      this.waiters.push(resolve);
      this.socket.once("error", reject);
      setTimeout(() => reject(new Error("smtp timeout waiting for reply")), 15000);
    });
  }

  // reads a possibly multiline reply: "250-..." continues, "250 ..." ends
  private async reply(): Promise<{ code: number; text: string }> {
    let text = "";
    let code = 0;
    for (;;) {
      const line = await this.nextLine();
      const m = line.match(/^(\d{3})([- ])(.*)$/);
      if (!m) throw new Error(`malformed smtp reply: ${line}`);
      code = Number.parseInt(m[1], 10);
      text += (text ? "\n" : "") + m[3];
      if (m[2] === " ") break;
    }
    return { code, text };
  }

  private send(line: string): void {
    this.socket.write(line + "\r\n");
  }

  async expect(want: number, what: string): Promise<string> {
    const { code, text } = await this.reply();
    if (code !== want) throw new Error(`${what}: expected ${want}, got ${code} — ${text}`);
    return text;
  }

  async converse(config: NotifyConfig, message: string): Promise<void> {
    await this.expect(220, "banner");
    this.send("EHLO nightcrew.local");
    await this.expect(250, "ehlo");
    this.send("AUTH LOGIN");
    await this.expect(334, "auth login");
    this.send(Buffer.from(config.user, "utf-8").toString("base64"));
    await this.expect(334, "auth user");
    this.send(Buffer.from(config.pass, "utf-8").toString("base64"));
    await this.expect(235, "auth pass");
    this.send(`MAIL FROM:<${config.user}>`);
    await this.expect(250, "mail from");
    this.send(`RCPT TO:<${config.to}>`);
    await this.expect(250, "rcpt to");
    this.send("DATA");
    await this.expect(354, "data");
    this.socket.write(message + "\r\n.\r\n");
    await this.expect(250, "message body");
    this.send("QUIT");
    this.socket.end();
  }
}

export function smtpSend(config: NotifyConfig, message: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = config.tls
      ? tlsConnect({ host: config.host, port: config.port, servername: config.host, timeout: 15000 })
      : netConnect({ host: config.host, port: config.port, timeout: 15000 });
    socket.once("error", reject);
    const dialogue = new SmtpDialogue(socket);
    const onReady = () => {
      dialogue
        .converse(config, message)
        .then(resolve, reject);
    };
    if (config.tls) socket.once("secureConnect", onReady);
    else socket.once("connect", onReady);
  });
}

// ---------- the digest email ----------

export function buildShiftEmail(runsDir: string): { subject: string; body: string } | null {
  const digest = latestMorningReport(runsDir);
  if (!digest) return null;
  const responses = loadResponses(runsDir);
  const escalations = buildEscalations(digest, responses);
  const open = escalations.filter((e) => !e.answered);

  const subject = `nightcrew — shift ${digest.date} complete: ${digest.cycles || "?"} cycles, ${open.length} escalation${open.length === 1 ? "" : "s"} need${open.length === 1 ? "s" : ""} you`;

  const body = [
    `morning report: ${digest.path}`,
    ``,
    digest.happened.split("\n").slice(0, 8).join("\n").slice(0, 1200),
    ``,
    open.length
      ? `needs your answer (${open.length}):\n${open.map((e, i) => `\n${i + 1}. ${e.text}`).join("\n")}`
      : `nothing needs you — every escalation is answered.`,
    ``,
    `answer by editing runs/human-response-${new Date().toISOString().split("T")[0]}.md, or through npm run inbox if the shift machine is yours.`,
    ``,
    `— nightcrew · this mail is generated once per shift; unconfigure NIGHT_SMTP_URL to silence it`,
  ].join("\n");

  return { subject, body };
}

export async function notifyShiftComplete(
  runsDir: string,
  env: NodeJS.ProcessEnv = process.env,
  sendFn: typeof smtpSend = smtpSend,
): Promise<NotifyResult> {
  const config = loadNotifyConfig(env);
  if (!config) {
    return { sent: false, reason: "notifications unconfigured — set NIGHT_SMTP_URL and NIGHT_NOTIFY_TO; silence is honest, not an error" };
  }
  const email = buildShiftEmail(runsDir);
  if (!email) {
    return { sent: false, reason: "no morning report found — nothing to notify about" };
  }
  try {
    await sendFn(config, buildMessage(config.user, config.to, email.subject, email.body));
    return { sent: true, to: config.to };
  } catch (e: any) {
    return { sent: false, reason: `smtp failed: ${e.message || e}` };
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const runsDir = process.env.NIGHT_RUNS_DIR || "runs";
  notifyShiftComplete(runsDir).then((r) => {
    console.log(r.sent ? `notification sent to ${r.to}` : `notification not sent — ${r.reason}`);
    // honest silence is not a failure: only an smtp error (a configured attempt that failed) exits nonzero
    process.exit(r.sent || !r.reason?.startsWith("smtp failed") ? 0 : 1);
  }, (e) => {
    console.error(`notification error — ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  });
}
