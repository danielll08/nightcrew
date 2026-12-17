import { spawnSync, spawn, type SpawnSyncOptions, type SpawnOptions } from "node:child_process";
import { dirname } from "node:path";
import { existsSync } from "node:fs";

function getSafeEnv(cwd?: string): Record<string, string> {
  const nodeDir = dirname(process.execPath);
  const basePaths = ["/usr/local/bin", "/usr/bin", "/bin"];
  if (existsSync(nodeDir) && !basePaths.includes(nodeDir)) {
    basePaths.push(nodeDir);
  }

  const safeEnv: Record<string, string> = {
    PATH: basePaths.join(":"),
    HOME: process.env.HOME || "",
    USER: process.env.USER || "",
    LANG: process.env.LANG || "en_US.UTF-8",
    LC_ALL: process.env.LC_ALL || "en_US.UTF-8",
    NODE_PATH: process.env.NODE_PATH || "",
  };

  const allowlist = [
    "NIGHT_MAX_DELEGATIONS",
    "NIGHT_SHIFT_HOURS",
    "CODING_CLI",
    "GEMINI_API_KEY",
    "NIGHT_RUNS_DIR",
    "NIGHT_STATE_DIR",
    "SONAR_TOKEN",
  ];

  for (const key of allowlist) {
    if (process.env[key]) {
      safeEnv[key] = process.env[key]!;
    }
  }

  if (cwd) {
    safeEnv.PWD = cwd;
  }

  return safeEnv;
}

export function resolveBinary(name: string): string {
  if (name.includes("/") || name.includes("\\")) return name;

  const ambientPath = process.env.PATH || "";
  const paths = ambientPath.split(":");
  for (const p of paths) {
    const fullPath = `${p}/${name}`;
    if (existsSync(fullPath)) {
      return fullPath;
    }
  }
  return name;
}

export function safeSpawnSync(command: string, args: readonly string[], options: { cwd?: string; encoding?: string; timeout?: number; maxBuffer?: number; input?: string } = {}) {
  return spawnSync(resolveBinary(command), args, {
    ...options,
    env: getSafeEnv(options.cwd),
  } as SpawnSyncOptions);
}

export function safeSpawn(command: string, args: readonly string[], options: { cwd?: string; stdio?: any; env?: any } = {}) {
  const safeEnv = {
    ...getSafeEnv(options.cwd),
    ...(options.env || {}),
  };

  return spawn(resolveBinary(command), args, {
    ...options,
    env: safeEnv,
  } as SpawnOptions);
}
