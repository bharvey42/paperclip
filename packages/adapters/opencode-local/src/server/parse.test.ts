import { describe, expect, it } from "vitest";
import {
  isOpenCodeUnknownSessionError,
  mergeOpenCodeOutputs,
  parseOpenCodeExport,
  parseOpenCodeJsonl,
} from "./parse.js";

describe("parseOpenCodeJsonl", () => {
  it("parses assistant text, usage, cost, and errors", () => {
    const stdout = [
      JSON.stringify({
        type: "text",
        sessionID: "session_123",
        part: { text: "Hello from OpenCode" },
      }),
      JSON.stringify({
        type: "step_finish",
        sessionID: "session_123",
        part: {
          reason: "done",
          cost: 0.0025,
          tokens: {
            input: 120,
            output: 40,
            reasoning: 10,
            cache: { read: 20, write: 0 },
          },
        },
      }),
      JSON.stringify({
        type: "error",
        sessionID: "session_123",
        error: { message: "model unavailable" },
      }),
    ].join("\n");

    const parsed = parseOpenCodeJsonl(stdout);
    expect(parsed.sessionId).toBe("session_123");
    expect(parsed.summary).toBe("Hello from OpenCode");
    expect(parsed.usage).toEqual({
      inputTokens: 120,
      cachedInputTokens: 20,
      outputTokens: 50,
    });
    expect(parsed.costUsd).toBeCloseTo(0.0025, 6);
    expect(parsed.errorMessage).toContain("model unavailable");
    expect(parsed.toolErrors).toEqual([]);
  });

  it("keeps failed tool calls separate from fatal run errors", () => {
    const stdout = [
      JSON.stringify({
        type: "tool_use",
        sessionID: "session_123",
        part: {
          state: {
            status: "error",
            error: "File not found: e2b-adapter-result.txt",
          },
        },
      }),
      JSON.stringify({
        type: "text",
        sessionID: "session_123",
        part: { text: "Recovered and completed the task" },
      }),
    ].join("\n");

    const parsed = parseOpenCodeJsonl(stdout);
    expect(parsed.sessionId).toBe("session_123");
    expect(parsed.summary).toBe("Recovered and completed the task");
    expect(parsed.errorMessage).toBeNull();
    expect(parsed.toolErrors).toEqual(["File not found: e2b-adapter-result.txt"]);
  });

  it("detects unknown session errors", () => {
    expect(isOpenCodeUnknownSessionError("Session not found: s_123", "")).toBe(true);
    expect(isOpenCodeUnknownSessionError("", "unknown session id")).toBe(true);
    expect(isOpenCodeUnknownSessionError("all good", "")).toBe(false);
  });
});

describe("parseOpenCodeExport", () => {
  // Fixture captured from `opencode export ses_xxx` on opencode 1.15.10 with
  // the deepseek/deepseek-chat provider returning "pong".
  const successExport = JSON.stringify({
    info: {
      id: "ses_1aca206fcffeXS6FizvVPCscGW",
      slug: "stellar-nebula",
      agent: "build",
      model: { id: "deepseek-chat", providerID: "deepseek", variant: "default" },
      cost: 0.000273532,
      tokens: {
        input: 81,
        output: 2,
        reasoning: 0,
        cache: { read: 9344, write: 0 },
      },
    },
    messages: [
      {
        info: {
          role: "user",
          id: "msg_user",
          sessionID: "ses_1aca206fcffeXS6FizvVPCscGW",
        },
        parts: [{ type: "text", text: "Reply with exactly: pong" }],
      },
      {
        info: {
          role: "assistant",
          mode: "build",
          agent: "build",
          cost: 0.000273532,
          tokens: {
            input: 81,
            output: 2,
            reasoning: 0,
            cache: { read: 9344, write: 0 },
          },
          finish: "stop",
          time: { created: 1, completed: 2 },
          id: "msg_assistant",
          sessionID: "ses_1aca206fcffeXS6FizvVPCscGW",
        },
        parts: [
          { type: "step-start" },
          { type: "text", text: "pong" },
          {
            type: "step-finish",
            reason: "stop",
            tokens: { input: 81, output: 2, reasoning: 0, cache: { read: 9344, write: 0 } },
            cost: 0.000273532,
          },
        ],
      },
    ],
  });

  it("extracts text, usage, and cost from the last assistant message", () => {
    const parsed = parseOpenCodeExport(successExport);
    expect(parsed.sessionId).toBe("ses_1aca206fcffeXS6FizvVPCscGW");
    expect(parsed.summary).toBe("pong");
    expect(parsed.usage).toEqual({
      inputTokens: 81,
      cachedInputTokens: 9344,
      outputTokens: 2,
    });
    expect(parsed.costUsd).toBeCloseTo(0.000273532, 9);
    expect(parsed.errorMessage).toBeNull();
  });

  it("strips the leading `Exporting session:` banner from real CLI output", () => {
    const cliOutput = `Exporting session: ses_1aca206fcffeXS6FizvVPCscGW\n${successExport}`;
    const parsed = parseOpenCodeExport(cliOutput);
    expect(parsed.summary).toBe("pong");
  });

  it("uses the LAST assistant message for resumed sessions with prior turns", () => {
    const multiTurn = JSON.stringify({
      info: { id: "ses_multi" },
      messages: [
        { info: { role: "user" }, parts: [{ type: "text", text: "first prompt" }] },
        { info: { role: "assistant" }, parts: [{ type: "text", text: "old reply" }] },
        { info: { role: "user" }, parts: [{ type: "text", text: "second prompt" }] },
        {
          info: {
            role: "assistant",
            tokens: { input: 10, output: 5, cache: { read: 0 } },
            cost: 0.001,
            time: { created: 1, completed: 2 },
          },
          parts: [{ type: "text", text: "new reply" }],
        },
      ],
    });
    const parsed = parseOpenCodeExport(multiTurn);
    expect(parsed.summary).toBe("new reply");
    expect(parsed.usage.outputTokens).toBe(5);
    expect(parsed.costUsd).toBeCloseTo(0.001, 6);
  });

  it("surfaces tool errors from the assistant message parts", () => {
    const withToolError = JSON.stringify({
      info: { id: "ses_tool_err" },
      messages: [
        {
          info: {
            role: "assistant",
            time: { created: 1, completed: 2 },
            tokens: { input: 0, output: 0, cache: { read: 0 } },
          },
          parts: [
            {
              type: "tool",
              state: { status: "error", error: "permission denied: bash" },
            },
          ],
        },
      ],
    });
    const parsed = parseOpenCodeExport(withToolError);
    expect(parsed.errorMessage).toContain("permission denied: bash");
  });

  it("flags assistant message that never completed as an error", () => {
    const incomplete = JSON.stringify({
      info: { id: "ses_stalled" },
      messages: [
        { info: { role: "user" }, parts: [{ type: "text", text: "hi" }] },
        {
          info: { role: "assistant", finish: "", time: { created: 1 } },
          parts: [{ type: "step-start" }],
        },
      ],
    });
    const parsed = parseOpenCodeExport(incomplete);
    expect(parsed.summary).toBe("");
    expect(parsed.errorMessage).toMatch(/without an assistant response/);
  });

  it("returns empty parse for malformed input", () => {
    const parsed = parseOpenCodeExport("not json at all");
    expect(parsed.summary).toBe("");
    expect(parsed.sessionId).toBeNull();
    expect(parsed.errorMessage).toBeNull();
  });
});

describe("mergeOpenCodeOutputs", () => {
  const baseEmpty = {
    sessionId: null,
    summary: "",
    usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
    costUsd: 0,
    errorMessage: null,
    toolErrors: [] as string[],
  } as const;

  it("returns primary unchanged when fallback is null", () => {
    const primary = { ...baseEmpty, sessionId: "ses_a", summary: "ok" };
    expect(mergeOpenCodeOutputs(primary, null)).toEqual(primary);
  });

  it("fills empty summary/usage/cost from the fallback", () => {
    const primary = { ...baseEmpty, sessionId: "ses_a" };
    const fallback = {
      sessionId: "ses_a",
      summary: "fallback text",
      usage: { inputTokens: 10, cachedInputTokens: 5, outputTokens: 3 },
      costUsd: 0.002,
      errorMessage: null,
      toolErrors: [],
    };
    const merged = mergeOpenCodeOutputs(primary, fallback);
    expect(merged.summary).toBe("fallback text");
    expect(merged.usage.inputTokens).toBe(10);
    expect(merged.costUsd).toBeCloseTo(0.002, 6);
  });

  it("prefers primary values when both are present", () => {
    const primary = {
      sessionId: "ses_a",
      summary: "primary text",
      usage: { inputTokens: 100, cachedInputTokens: 50, outputTokens: 20 },
      costUsd: 0.01,
      errorMessage: null,
      toolErrors: [],
    };
    const fallback = {
      sessionId: "ses_a",
      summary: "fallback text",
      usage: { inputTokens: 1, cachedInputTokens: 1, outputTokens: 1 },
      costUsd: 0.0001,
      errorMessage: null,
      toolErrors: [],
    };
    const merged = mergeOpenCodeOutputs(primary, fallback);
    expect(merged.summary).toBe("primary text");
    expect(merged.usage.inputTokens).toBe(100);
    expect(merged.costUsd).toBeCloseTo(0.01, 6);
  });

  it("concatenates error messages from both sources", () => {
    const primary = { ...baseEmpty, errorMessage: "auth failed" };
    const fallback = { ...baseEmpty, errorMessage: "no response" };
    const merged = mergeOpenCodeOutputs(primary, fallback);
    expect(merged.errorMessage).toBe("auth failed\nno response");
  });
});
