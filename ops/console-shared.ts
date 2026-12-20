// console-shared.ts — leaf module of the operator console: escaping, micro-markdown,
// time formatting and the shared types. No imports from other console modules, so every
// layer above can depend on it without cycles.

export interface MorningDigest {
  date: string;
  path: string;
  elapsedHours: string;
  cycles: string;
  happened: string;
  needsAttention: string[];
  stats: Array<[string, string]>;
}

export interface Escalation {
  text: string;
  answered: boolean;
  evidenceFile?: string;
  answers: Array<{ when: string; text: string }>;
}

export function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}


export function mdLite(s: string): string {
  return esc(s)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\n{2,}/g, "</p><p>")
    .replace(/\n/g, "<br>");
}


export function relTime(iso: string, now: Date): string {
  const mins = Math.round((now.getTime() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

