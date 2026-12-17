import { spawnSync, spawn } from "node:child_process";

export function safeSpawnSync(command: string, args: readonly string[], options: { cwd?: string; encoding?: string; timeout?: number; maxBuffer?: number; input?: string } = {}) {
  const safeEnv = {
    PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
    HOME: process.env.HOME || "",
    USER: process.env.USER || "",
    LANG: process.env.LANG || "en_US.UTF-8",
    LC_ALL: process.env.LC_ALL || "en_US.UTF-8",
    TMPDIR: process.env.TMPDIR || "/tmp",
    NODE_PATH: process.env.NODE_PATH || "",
    ...(process.env.NIGHT_MAX_DELEGATIONS ? { NIGHT_MAX_DELEGATIONS: process.env.NIGHT_MAX_DELEGATIONS } : {}),
    ...(process.env.NIGHT_SHIFT_HOURS ? { NIGHT_SHIFT_HOURS: process.env.NIGHT_SHIFT_HOURS } : {}),
    ...(process.env.CODING_CLI ? { CODING_CLI: process.env.CODING_CLI } : {}),
    ...(process.env.GEMINI_API_KEY ? { GEMINI_API_KEY: process.env.GEMINI_API_KEY } : {}),
    ...(process.env.NIGHT_RUNS_DIR ? { NIGHT_RUNS_DIR: process.env.NIGHT_RUNS_DIR } : {}),
    ...(process.env.NIGHT_STATE_DIR ? { NIGHT_STATE_DIR: process.env.NIGHT_STATE_DIR } : {}),
    ...(process.env.SONAR_TOKEN ? { SONAR_TOKEN: process.env.SONAR_TOKEN } : {}),
    ...(options.cwd ? { PWD: options.cwd } : {}),
  };

  return spawnSync(command, args, {
    ...options,
    env: safeEnv as any,
  } as any);
}

export function safeSpawn(command: string, args: readonly string[], options: { cwd?: string; stdio?: any; env?: any } = {}) {
  const safeEnv = {
    PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
    HOME: process.env.HOME || "",
    USER: process.env.USER || "",
    LANG: process.env.LANG || "en_US.UTF-8",
    LC_ALL: process.env.LC_ALL || "en_US.UTF-8",
    TMPDIR: process.env.TMPDIR || "/tmp",
    NODE_PATH: process.env.NODE_PATH || "",
    ...(process.env.NIGHT_MAX_DELEGATIONS ? { NIGHT_MAX_DELEGATIONS: process.env.NIGHT_MAX_DELEGATIONS } : {}),
    ...(process.env.NIGHT_SHIFT_HOURS ? { NIGHT_SHIFT_HOURS: process.env.NIGHT_SHIFT_HOURS } : {}),
    ...(process.env.CODING_CLI ? { CODING_CLI: process.env.CODING_CLI } : {}),
    ...(process.env.GEMINI_API_KEY ? { GEMINI_API_KEY: process.env.GEMINI_API_KEY } : {}),
    ...(process.env.NIGHT_RUNS_DIR ? { NIGHT_RUNS_DIR: process.env.NIGHT_RUNS_DIR } : {}),
    ...(process.env.NIGHT_STATE_DIR ? { NIGHT_STATE_DIR: process.env.NIGHT_STATE_DIR } : {}),
    ...(process.env.SONAR_TOKEN ? { SONAR_TOKEN: process.env.SONAR_TOKEN } : {}),
    ...(options.cwd ? { PWD: options.cwd } : {}),
    ...(options.env || {}),
  };

  return spawn(command, args, {
    ...options,
    env: safeEnv as any,
  } as any);
}
