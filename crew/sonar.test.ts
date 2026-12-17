import { describe, it, mock } from "node:test";
import { strictEqual, rejects } from "node:assert";
import { sonarApi, fetchOpenIssues, fetchGateStatus, fetchMeasures, parseOpenIssues } from "./sonar.ts";

describe("sonar client tests", () => {
  it("throws sonar-unconfigured when SONAR_TOKEN is missing", async () => {
    const oldToken = process.env.SONAR_TOKEN;
    delete process.env.SONAR_TOKEN;
    await rejects(async () => {
      await sonarApi("test");
    }, { message: "sonar-unconfigured" });
    if (oldToken !== undefined) {
      process.env.SONAR_TOKEN = oldToken;
    }
  });

  it("successfully fetches and parses open issues", async () => {
    process.env.SONAR_TOKEN = "fake-token";
    const mockResponse = {
      issues: [
        {
          key: "ISSUE_1",
          rule: "typescript:S100",
          message: "Fix naming",
          severity: "MAJOR",
          component: "danielll08_nightcrew:crew/sonar.ts",
          line: 10
        },
        {
          key: "ISSUE_2",
          rule: "typescript:S101",
          message: "Another issue",
          severity: "MINOR",
          component: "crew/sonar.ts",
          line: 20
        }
      ]
    };

    const fetchMock = mock.fn(async () => ({
      ok: true,
      json: async () => mockResponse
    }));
    //@ts-ignore
    globalThis.fetch = fetchMock;

    const issues = await fetchOpenIssues();
    strictEqual(issues.length, 2);
    strictEqual(issues[0].key, "ISSUE_1");
    strictEqual(issues[0].file, "crew/sonar.ts");
    strictEqual(issues[0].line, 10);
    strictEqual(issues[1].file, "crew/sonar.ts");

    mock.reset();
    delete process.env.SONAR_TOKEN;
  });

  it("successfully fetches gate status", async () => {
    process.env.SONAR_TOKEN = "fake-token";
    const mockResponse = {
      projectStatus: {
        status: "OK",
        conditions: [{ metricKey: "coverage", status: "OK" }]
      }
    };

    const fetchMock = mock.fn(async () => ({
      ok: true,
      json: async () => mockResponse
    }));
    //@ts-ignore
    globalThis.fetch = fetchMock;

    const gate = await fetchGateStatus();
    strictEqual(gate.status, "OK");
    strictEqual(gate.conditions.length, 1);

    mock.reset();
    delete process.env.SONAR_TOKEN;
  });

  it("successfully fetches measures", async () => {
    process.env.SONAR_TOKEN = "fake-token";
    const mockResponse = {
      component: {
        measures: [
          { metric: "coverage", value: "90.5" },
          { metric: "bugs", value: "0" }
        ]
      }
    };

    const fetchMock = mock.fn(async () => ({
      ok: true,
      json: async () => mockResponse
    }));
    //@ts-ignore
    globalThis.fetch = fetchMock;

    const measures = await fetchMeasures();
    strictEqual(measures["coverage"], "90.5");
    strictEqual(measures["bugs"], "0");

    mock.reset();
    delete process.env.SONAR_TOKEN;
  });

  it("handles API error response (non-ok status)", async () => {
    process.env.SONAR_TOKEN = "fake-token";
    const fetchMock = mock.fn(async () => ({
      ok: false,
      status: 401,
      statusText: "Unauthorized"
    }));
    //@ts-ignore
    globalThis.fetch = fetchMock;

    await rejects(async () => {
      await sonarApi("test");
    }, /Sonar API error: 401 Unauthorized/);

    mock.reset();
    delete process.env.SONAR_TOKEN;
  });

  it("handles fetch exception / timeout error", async () => {
    process.env.SONAR_TOKEN = "fake-token";
    const fetchMock = mock.fn(async () => {
      throw new Error("Network failure");
    });
    //@ts-ignore
    globalThis.fetch = fetchMock;

    await rejects(async () => {
      await sonarApi("test");
    }, /Network failure/);

    mock.reset();
    delete process.env.SONAR_TOKEN;
  });

  it("parseOpenIssues handles empty or malformed data gracefully", () => {
    const res = parseOpenIssues(null);
    strictEqual(res.length, 0);

    const res2 = parseOpenIssues({});
    strictEqual(res2.length, 0);

    const res3 = parseOpenIssues({ issues: [{ key: "I1" }] });
    strictEqual(res3.length, 1);
    strictEqual(res3[0].file, "");
    strictEqual(res3[0].line, 0);

    const res4 = parseOpenIssues({ issues: [{ key: "I2", component: "proj:src/foo.ts", line: 15 }] });
    strictEqual(res4.length, 1);
    strictEqual(res4[0].file, "src/foo.ts");
    strictEqual(res4[0].line, 15);
  });

  it("sonarApi handles timeout abortController", async () => {
    process.env.SONAR_TOKEN = "fake-token";
    // Mock fetch that doesn't resolve immediately or throws AbortError
    const fetchMock = mock.fn(async (_url: string, options: any) => {
      if (options?.signal) {
        // simulate abort signal being triggered or error thrown
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      }
      return { ok: true, json: async () => ({}) };
    });
    //@ts-ignore
    globalThis.fetch = fetchMock;

    await rejects(async () => {
      await sonarApi("test");
    }, /Aborted/);

    mock.reset();
    delete process.env.SONAR_TOKEN;
  });

  it("fetchOpenIssues, fetchGateStatus, fetchMeasures invoke sonarApi and parse correctly", async () => {
    process.env.SONAR_TOKEN = "fake-token";
    const fetchMock = mock.fn(async (url: string) => {
      if (url.includes("issues/search")) {
        return { ok: true, json: async () => ({ issues: [{ key: "ISS", component: "a:b.ts" }] }) };
      }
      if (url.includes("qualitygates/project_status")) {
        return { ok: true, json: async () => ({ projectStatus: { status: "WARN", conditions: [] } }) };
      }
      if (url.includes("measures/component")) {
        return { ok: true, json: async () => ({ component: { measures: [{ metric: "bugs", value: "3" }] } }) };
      }
      return { ok: false, status: 404 };
    });
    //@ts-ignore
    globalThis.fetch = fetchMock;

    const issues = await fetchOpenIssues();
    strictEqual(issues.length, 1);
    strictEqual(issues[0].key, "ISS");

    const gate = await fetchGateStatus();
    strictEqual(gate.status, "WARN");

    const measures = await fetchMeasures();
    strictEqual(measures["bugs"], "3");

    mock.reset();
    delete process.env.SONAR_TOKEN;
  });
});

