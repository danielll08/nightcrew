import { appendFileSync, mkdirSync, openSync, fsyncSync, closeSync } from "node:fs";
import { join } from "node:path";

export type JournalLevel = "step" | "decision" | "crash" | "resume";

export class Journal {
  private logPath: string;

  constructor(runsDir: string) {
    mkdirSync(runsDir, { recursive: true });
    const date = new Date().toISOString().split("T")[0];
    this.logPath = join(runsDir, `nightshift-${date}.log`);
  }

  write(level: JournalLevel, message: string) {
    const timestamp = new Date().toISOString();
    const entry = `[${timestamp}] [${level.toUpperCase()}] ${message}\n`;
    appendFileSync(this.logPath, entry);
    const fd = openSync(this.logPath, 'r+');
    fsyncSync(fd);
    closeSync(fd);
  }
}
