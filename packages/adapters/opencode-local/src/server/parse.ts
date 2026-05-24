import { asNumber, asString, parseJson, parseObject } from "@paperclipai/adapter-utils/server-utils";

export interface ParsedOpenCodeOutput {
  sessionId: string | null;
  summary: string;
  usage: { inputTokens: number; cachedInputTokens: number; outputTokens: number };
  costUsd: number;
  errorMessage: string | null;
  toolErrors: string[];
}

function emptyParsed(): ParsedOpenCodeOutput {
  return {
    sessionId: null,
    summary: "",
    usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
    costUsd: 0,
    errorMessage: null,
    toolErrors: [],
  };
}

function errorText(value: unknown): string {
  if (typeof value === "string") return value;
  const rec = parseObject(value);
  const message = asString(rec.message, "").trim();
  if (message) return message;
  const data = parseObject(rec.data);
  const nestedMessage = asString(data.message, "").trim();
  if (nestedMessage) return nestedMessage;
  const name = asString(rec.name, "").trim();
  if (name) return name;
  const code = asString(rec.code, "").trim();
  if (code) return code;
  try {
    return JSON.stringify(rec);
  } catch {
    return "";
  }
}

export function parseOpenCodeJsonl(stdout: string): ParsedOpenCodeOutput {
  let sessionId: string | null = null;
  const messages: string[] = [];
  const errors: string[] = [];
  const toolErrors: string[] = [];
  const usage = {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
  };
  let costUsd = 0;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const event = parseJson(line);
    if (!event) continue;

    const currentSessionId = asString(event.sessionID, "").trim();
    if (currentSessionId) sessionId = currentSessionId;

    const type = asString(event.type, "");

    if (type === "text") {
      const part = parseObject(event.part);
      const text = asString(part.text, "").trim();
      if (text) messages.push(text);
      continue;
    }

    if (type === "step_finish") {
      const part = parseObject(event.part);
      const tokens = parseObject(part.tokens);
      const cache = parseObject(tokens.cache);
      usage.inputTokens += asNumber(tokens.input, 0);
      usage.cachedInputTokens += asNumber(cache.read, 0);
      usage.outputTokens += asNumber(tokens.output, 0) + asNumber(tokens.reasoning, 0);
      costUsd += asNumber(part.cost, 0);
      continue;
    }

    if (type === "tool_use") {
      const part = parseObject(event.part);
      const state = parseObject(part.state);
      if (asString(state.status, "") === "error") {
        const text = asString(state.error, "").trim();
        if (text) toolErrors.push(text);
      }
      continue;
    }

    if (type === "error") {
      const text = errorText(event.error ?? event.message).trim();
      if (text) errors.push(text);
      continue;
    }
  }

  return {
    sessionId,
    summary: messages.join("\n\n").trim(),
    usage,
    costUsd,
    errorMessage: errors.length > 0 ? errors.join("\n") : null,
    toolErrors,
  };
}

// Parse the JSON document emitted by `opencode export <sessionID>`.
//
// `opencode run --format json` in opencode 1.15.x regressed and stops emitting
// `text` and `step_finish` events for successful streaming generations — only
// `step_start` (and explicit `error` events for setup failures) reach stdout.
// This function recovers the missing data from the export, which dumps the
// full session as JSON after the run has been committed to SQLite.
//
// Returns the same shape as parseOpenCodeJsonl so the two can be merged.
export function parseOpenCodeExport(stdout: string): ParsedOpenCodeOutput {
  // The export command prefixes its JSON with a human-readable line:
  //   Exporting session: ses_xxx
  //   {...}
  // Strip anything before the first '{' on its own.
  const firstBrace = stdout.indexOf("\n{");
  const jsonText = firstBrace >= 0 ? stdout.slice(firstBrace + 1) : stdout;
  const data = parseJson(jsonText);
  if (!data) return emptyParsed();

  const root = parseObject(data);
  const info = parseObject(root.info);
  const sessionId = asString(info.id, "").trim() || null;

  const messages: unknown[] = Array.isArray(root.messages) ? root.messages : [];

  // The export contains the entire session transcript. For resumed sessions
  // that means previous turns too. We only care about the latest assistant
  // message (the response from the just-completed run).
  let lastAssistant: Record<string, unknown> | null = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = parseObject(messages[i]);
    const msgInfo = parseObject(msg.info);
    if (asString(msgInfo.role, "") === "assistant") {
      lastAssistant = msg;
      break;
    }
  }

  if (!lastAssistant) {
    return { ...emptyParsed(), sessionId };
  }

  const assistantInfo = parseObject(lastAssistant.info);
  const tokens = parseObject(assistantInfo.tokens);
  const cache = parseObject(tokens.cache);
  const usage = {
    inputTokens: asNumber(tokens.input, 0),
    cachedInputTokens: asNumber(cache.read, 0),
    outputTokens: asNumber(tokens.output, 0) + asNumber(tokens.reasoning, 0),
  };
  const costUsd = asNumber(assistantInfo.cost, 0);

  const parts: unknown[] = Array.isArray(lastAssistant.parts) ? lastAssistant.parts : [];
  const textChunks: string[] = [];
  const errors: string[] = [];
  for (const part of parts) {
    const p = parseObject(part);
    const ptype = asString(p.type, "");
    if (ptype === "text") {
      const text = asString(p.text, "").trim();
      if (text) textChunks.push(text);
      continue;
    }
    if (ptype === "tool") {
      const state = parseObject(p.state);
      if (asString(state.status, "") === "error") {
        const text = asString(state.error, "").trim();
        if (text) errors.push(text);
      }
      continue;
    }
  }

  // If the assistant message never finished (no completion time), surface that
  // as an error so the adapter doesn't silently log a successful run.
  const time = parseObject(assistantInfo.time);
  const finishReason = asString(assistantInfo.finish, "").trim();
  if (!asNumber(time.completed, 0) && textChunks.length === 0 && errors.length === 0) {
    errors.push(`OpenCode session ${sessionId ?? ""} ended without an assistant response${finishReason ? ` (finish=${finishReason})` : ""}`);
  }

  return {
    sessionId,
    summary: textChunks.join("\n\n").trim(),
    usage,
    costUsd,
    errorMessage: errors.length > 0 ? errors.join("\n") : null,
    toolErrors: [],
  };
}

// Combine the JSONL parse (primary) with the export parse (fallback). Use the
// primary's value when it's non-empty; fill from fallback otherwise. Error
// messages from both sources are concatenated.
export function mergeOpenCodeOutputs(
  primary: ParsedOpenCodeOutput,
  fallback: ParsedOpenCodeOutput | null,
): ParsedOpenCodeOutput {
  if (!fallback) return primary;
  const summary = primary.summary || fallback.summary;
  const usage = {
    inputTokens: primary.usage.inputTokens || fallback.usage.inputTokens,
    cachedInputTokens: primary.usage.cachedInputTokens || fallback.usage.cachedInputTokens,
    outputTokens: primary.usage.outputTokens || fallback.usage.outputTokens,
  };
  const costUsd = primary.costUsd || fallback.costUsd;
  const combinedErrors = [primary.errorMessage, fallback.errorMessage].filter(
    (v): v is string => typeof v === "string" && v.trim().length > 0,
  );
  return {
    sessionId: primary.sessionId ?? fallback.sessionId,
    summary,
    usage,
    costUsd,
    errorMessage: combinedErrors.length > 0 ? combinedErrors.join("\n") : null,
    toolErrors: [...primary.toolErrors, ...fallback.toolErrors],
  };
}

export function isOpenCodeUnknownSessionError(stdout: string, stderr: string): boolean {
  const haystack = `${stdout}\n${stderr}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");

  return /unknown\s+session|session\b.*\bnot\s+found|resource\s+not\s+found:.*[\\/]session[\\/].*\.json|notfounderror|no session/i.test(
    haystack,
  );
}
