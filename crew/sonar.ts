import { spawnSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";

const REPO_ROOT = process.cwd();
const PROJECT_KEY = "danielll08_nightcrew";

export async function sonarApi(path: string): Promise<any> {
  const token = process.env.SONAR_TOKEN;
  if (!token) {
    throw new Error("sonar-unconfigured");
  }

  const url = `https://sonarcloud.io/api/${path}`;
  const auth = "Basic " + Buffer.from(token + ":").toString("base64");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);

  try {
    const res = await fetch(url, {
      headers: { Authorization: auth },
      signal: controller.signal
    });
    clearTimeout(timeout);
    if (!res.ok) {
      throw new Error(`Sonar API error: ${res.status} ${res.statusText}`);
    }
    return await res.json();
  } catch (e: any) {
    clearTimeout(timeout);
    throw e;
  }
}

export function parseOpenIssues(data: any): Array<{ key: string; rule: string; message: string; severity: string; file: string; line: number }> {
  const issues = data?.issues || [];
  return issues.map((i: any) => {
    const component = i.component || "";
    const file = component.includes(":") ? component.split(":")[1] : component;
    return {
      key: i.key,
      rule: i.rule,
      message: i.message,
      severity: i.severity,
      file,
      line: i.line || 0
    };
  });
}

export async function fetchOpenIssues() {
  const data = await sonarApi(`issues/search?componentKeys=${PROJECT_KEY}&resolved=false&ps=20`);
  return parseOpenIssues(data);
}

export async function fetchGateStatus() {
  const data = await sonarApi(`qualitygates/project_status?projectKey=${PROJECT_KEY}`);
  return {
    status: data?.projectStatus?.status || "UNKNOWN",
    conditions: data?.projectStatus?.conditions || []
  };
}

export async function fetchMeasures() {
  const data = await sonarApi(`measures/component?component=${PROJECT_KEY}&metricKeys=coverage,bugs,vulnerabilities,code_smells,security_rating,reliability_rating`);
  const measures = data?.component?.measures || [];
  const result: Record<string, string> = {};
  for (const m of measures) {
    result[m.metric] = m.value;
  }
  return result;
}
