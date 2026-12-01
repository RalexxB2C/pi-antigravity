/**
 * SSE parser tests: the read buffer is compacted once per network chunk rather than
 * per line, so the parser must stay correct for every possible chunk boundary,
 * including boundaries that split a single `data:` line.
 */
import { rejects } from "node:assert/strict";
import { createAssistantMessageEventStream, type Api, type Model } from "@earendil-works/pi-ai";
import { streamResponse } from "../src/stream/stream.js";
import type { AssistantMessage } from "@earendil-works/pi-ai";

function sse(payload: unknown): string {
  // SSE dispatches an event at the blank line after its data lines.
  return `data: ${JSON.stringify(payload)}\n\n`;
}

const BODY =
  sse({ response: { candidates: [{ content: { parts: [{ text: "Hello" }] } }] } }) +
  sse({
    response: { candidates: [{ content: { parts: [{ text: " world", thought: false }] } }] },
  }) +
  sse({ response: { candidates: [{ content: { parts: [{ thought: true, text: "hmm" }] } }] } }) +
  sse({
    response: {
      candidates: [
        {
          content: { parts: [{ functionCall: { name: "read", args: { path: "a.ts" } } }] },
          finishReason: "STOP",
        },
      ],
      usageMetadata: {
        promptTokenCount: 100,
        cachedContentTokenCount: 40,
        candidatesTokenCount: 7,
        thoughtsTokenCount: 3,
        totalTokenCount: 110,
      },
      modelVersion: "gemini-3.7-flash-n",
      responseId: "resp-123",
    },
  }) +
  "data: [DONE]\n";

function makeOutput(): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    // SAFETY: `api` is a branded literal union that no test string satisfies. Every
    // assertion in this file reads content, stopReason and usage; `api` is never dispatched on.
    api: "antigravity" as unknown as AssistantMessage["api"],
    provider: "antigravity",
    model: "gemini-3.7-flash",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 0,
  } as AssistantMessage;
}

function responseFromChunks(chunks: string[]): Response {
  const encoder = new TextEncoder();
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i >= chunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(chunks[i]!));
      i += 1;
    },
  });
  return new Response(body);
}

function splitEvery(text: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

async function run(chunks: string[], model?: Model<Api>) {
  const stream = createAssistantMessageEventStream();
  const output = makeOutput();
  const hasContent = await streamResponse(responseFromChunks(chunks), stream, output, model);
  stream.end();
  const events: string[] = [];
  for await (const event of stream) events.push(event.type);
  return { hasContent, output, events };
}

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

async function main() {
  // Every chunk size from 1 byte (splits every line) up to the whole body at once.
  const sizes = [1, 2, 3, 5, 7, 13, 64, 257, BODY.length];
  let baseline: string | undefined;

  for (const size of sizes) {
    const { hasContent, output, events } = await run(splitEvery(BODY, size));
    assert(hasContent, `chunk size ${size}: expected content`);

    const text = output.content
      .filter((b) => b.type === "text")
      .map((b) => (b as { text: string }).text)
      .join("");
    const thinking = output.content
      .filter((b) => b.type === "thinking")
      .map((b) => (b as { thinking: string }).thinking)
      .join("");
    const toolCalls = output.content.filter((b) => b.type === "toolCall");

    assert(text === "Hello world", `chunk size ${size}: text was ${JSON.stringify(text)}`);
    assert(thinking === "hmm", `chunk size ${size}: thinking was ${JSON.stringify(thinking)}`);
    assert(toolCalls.length === 1, `chunk size ${size}: expected 1 tool call`);
    assert(
      (toolCalls[0] as { name: string }).name === "read",
      `chunk size ${size}: tool call name`,
    );
    assert(output.stopReason === "toolUse", `chunk size ${size}: stopReason ${output.stopReason}`);
    assert(output.rawStopReason === "STOP", `chunk size ${size}: rawStopReason ${output.rawStopReason}`);
    assert(output.usage.input === 60, `chunk size ${size}: input ${output.usage.input}`);
    assert(output.usage.cacheRead === 40, `chunk size ${size}: cacheRead`);
    assert(output.usage.output === 10, `chunk size ${size}: output ${output.usage.output}`);
    assert(output.usage.reasoning === 3, `chunk size ${size}: reasoning ${output.usage.reasoning}`);
    assert(output.usage.totalTokens === 110, `chunk size ${size}: totalTokens`);
    assert(
      output.responseModel === "gemini-3.7-flash-n",
      `chunk size ${size}: responseModel ${output.responseModel}`,
    );
    assert(output.responseId === "resp-123", `chunk size ${size}: responseId ${output.responseId}`);

    // Chunk boundaries must not change the emitted event sequence.
    const signature = events.join(",");
    baseline ??= signature;
    assert(
      signature === baseline,
      `chunk size ${size}: event sequence drifted\n  ${signature}\n  ${baseline}`,
    );
  }

  // A body with no trailing newline on the last line still parses the earlier lines.
  const truncated = BODY.slice(0, BODY.lastIndexOf("data: [DONE]"));
  const { hasContent } = await run([truncated.slice(0, 40), truncated.slice(40)]);
  assert(hasContent, "truncated body: expected content");

  const dummyModel = {
    id: "gemini-3.7-flash",
    cost: { input: 0.1, output: 0.4, cacheRead: 0.025, cacheWrite: 0.1 },
  } as Model<Api>;
  const costRun = await run([BODY], dummyModel);
  assert(
    Math.abs(costRun.output.usage.cost.total - 0.000011) < 1e-9,
    "cost calculation matches expected total",
  );
  assert(
    Math.abs(costRun.output.usage.cost.input - 0.000006) < 1e-9,
    "cost calculation matches expected input",
  );

  const noCostModel = { id: "unknown-custom" } as Model<Api>;
  const noCostRun = await run([BODY], noCostModel);
  assert(noCostRun.output.usage.cost.total === 0, "omitted cost defaults total to 0");
  assert(noCostRun.output.usage.cost.input === 0, "omitted cost defaults input to 0");

  const midStream = `${sse({
    response: {
      candidates: [{ content: { parts: [{ thought: true, text: "planning" }] } }],
      usageMetadata: { promptTokenCount: 10, totalTokenCount: 10 },
    },
  })}\n{\n  "error": {\n    "code": 503,\n    "message": "No capacity available for model gemini-3.8-flash-medium on the server",\n    "status": "UNAVAILABLE"\n  }\n}\n`;
  await rejects(run([midStream]), /no capacity|503/i);

  const unfinished = sse({
    response: { candidates: [{ content: { parts: [{ text: "cut off" }] } }] },
  });
  await rejects(run([unfinished]), /terminated before completion/);

  // An error must cancel the reader, not abandon it: an abandoned reader keeps the
  // upstream socket generating and leaves the stall watchdog armed.
  let upstreamCancelled = false;
  const encoder = new TextEncoder();
  const stuck = new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(encoder.encode(sse({ error: { code: 429, message: "quota" } })));
        // Stay open after the error chunk so only an explicit cancel ends the body.
        return new Promise<void>(() => {});
      },
      cancel() {
        upstreamCancelled = true;
      },
    }),
  );
  await rejects(
    streamResponse(stuck, createAssistantMessageEventStream(), makeOutput()),
    /quota|429/i,
  );
  assert(upstreamCancelled, "a failed stream must cancel its reader");

  // A safety block produces no content, so the failure has to name its cause.
  const blocked = sse({
    response: {
      candidates: [{ content: { parts: [] }, finishReason: "SAFETY" }],
      usageMetadata: { promptTokenCount: 10, totalTokenCount: 10 },
    },
  });
  const blockedRun = await run([blocked]);
  assert(
    blockedRun.output.stopReason === "error",
    `safety block stopReason ${blockedRun.output.stopReason}`,
  );
  assert(blockedRun.output.rawStopReason === "SAFETY", "rawStopReason keeps the wire reason");
  assert(
    /SAFETY/.test(blockedRun.output.errorMessage ?? ""),
    `safety block names the finish reason, got ${JSON.stringify(blockedRun.output.errorMessage)}`,
  );
  assert(
    (await run([sse({ response: { candidates: [{ content: { parts: [] }, finishReason: "OTHER" }] } })]))
      .output.errorMessage?.includes("finishReason=OTHER") === true,
    "an unrecognised finish reason is reported verbatim",
  );

  // The backend cuts a long turn at its own output ceiling and reports CONTINUATION
  // rather than MAX_TOKENS. What arrived is real output, so the turn must survive as a
  // truncation: an error here discards a turn the user paid for and stops the loop.
  const continuation = sse({
    response: {
      candidates: [
        {
          content: { parts: [{ thought: true, text: "planning" }, { text: "partial" }] },
          finishReason: "CONTINUATION",
        },
      ],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 65536, totalTokenCount: 65546 },
    },
  });
  const continuationRun = await run([continuation]);
  assert(
    continuationRun.output.stopReason === "length",
    `provider continuation is a truncation, got ${continuationRun.output.stopReason}`,
  );
  assert(
    continuationRun.output.rawStopReason === "CONTINUATION",
    "rawStopReason keeps CONTINUATION",
  );
  assert(
    continuationRun.output.errorMessage === undefined,
    `provider continuation is not an error, got ${JSON.stringify(continuationRun.output.errorMessage)}`,
  );
  assert(
    continuationRun.output.content.some((b) => b.type === "text"),
    "provider continuation keeps the partial turn",
  );

  // One event may span several `data:` lines: they are only a payload after the
  // blank-line separator, joined with "\n". A parser that parses each line on its
  // own drops every fragment of this frame.
  const multiLineBody =
    [
      ": keep-alive comment",
      "event: message",
      "id: 7",
      "retry: 1000",
      'data: {"response": {',
      'data:   "candidates": [',
      'data:     {"content": {"parts": [{"text": "multi"}]}, "finishReason": "STOP"}',
      "data:   ]",
      "data: }}",
    ].join("\n") +
    "\n" +
    "\n";
  for (const size of [1, 2, 7, multiLineBody.length]) {
    const multi = await run(splitEvery(multiLineBody, size));
    const text = multi.output.content
      .filter((b) => b.type === "text")
      .map((b) => (b as { text: string }).text)
      .join("");
    assert(text === "multi", `multi-line data (chunk ${size}): text ${JSON.stringify(text)}`);
    assert(multi.output.stopReason === "stop", `multi-line data (chunk ${size}): stopReason`);
  }

  // A pretty-printed frame cut at a JSON-safe boundary also parses only once joined.
  const cutFrameBody = [
    'data: {"response":{"candidates":[{"content":{"parts":[{"text":"cut"}]},',
    'data: "finishReason":"STOP"}]}}',
    "",
    "",
  ].join("\n");
  for (const size of [1, 3, 11, cutFrameBody.length]) {
    const cut = await run(splitEvery(cutFrameBody, size));
    const text = cut.output.content
      .filter((b) => b.type === "text")
      .map((b) => (b as { text: string }).text)
      .join("");
    assert(text === "cut", `cut frame (chunk ${size}): text ${JSON.stringify(text)}`);
    assert(cut.output.stopReason === "stop", `cut frame (chunk ${size}): stopReason`);
  }

  // A data frame that is still not JSON after joining is corruption, not a
  // foreign body: it must fail instead of silently dropping the delta.
  await rejects(run(["data: {\n\n"]), /not valid JSON/);

  // Synthetic tool-call IDs must be reproducible across process restarts and
  // distinct for distinct calls, so a global counter is not acceptable.
  const syntheticIdBody = (name: string, path: string): string =>
    sse({
      response: {
        candidates: [
          {
            content: { parts: [{ functionCall: { name, args: { path } } }] },
            finishReason: "STOP",
          },
        ],
      },
    });
  const idOf = (result: Awaited<ReturnType<typeof run>>): string =>
    (result.output.content.find((b) => b.type === "toolCall") as { id: string }).id;
  const firstRun = await run([syntheticIdBody("read", "a.ts")]);
  const secondRun = await run([syntheticIdBody("read", "a.ts")]);
  const id = idOf(firstRun);
  assert(id === idOf(secondRun), `synthetic id is stable, got ${id} and ${idOf(secondRun)}`);
  assert(/^[a-zA-Z0-9_-]{1,64}$/.test(id), `synthetic id is valid, got ${JSON.stringify(id)}`);
  assert(
    id !== idOf(await run([syntheticIdBody("read", "b.ts")])),
    "synthetic ids differ for different arguments",
  );
  assert(
    id !== idOf(await run([syntheticIdBody("write", "a.ts")])),
    "synthetic ids differ for different tool names",
  );

  // A cache-hit count above the prompt total must not make input negative.
  const overCachedBody = sse({
    response: {
      candidates: [{ content: { parts: [{ text: "x" }] }, finishReason: "STOP" }],
      usageMetadata: {
        promptTokenCount: 10,
        cachedContentTokenCount: 40,
        candidatesTokenCount: 1,
        totalTokenCount: 11,
      },
    },
  });
  const overCachedRun = await run([overCachedBody]);
  assert(
    overCachedRun.output.usage.input === 0,
    `input clamps at zero, got ${overCachedRun.output.usage.input}`,
  );

  // agy answers a functionCall turn as text, then the call, then an empty text part
  // before STOP. The block order must survive that, and the empty tail must not
  // become a third block the next request would send back.
  const agyOrderBody =
    sse({
      response: { candidates: [{ content: { parts: [{ text: "I will run it." }] } }] },
    }) +
    sse({
      response: {
        candidates: [
          {
            content: {
              parts: [{ thoughtSignature: "sig-call", functionCall: { name: "run_command", args: { CommandLine: "echo 1" } } }],
            },
          },
        ],
      },
    }) +
    sse({
      response: {
        candidates: [{ content: { parts: [{ text: "" }] }, finishReason: "STOP" }],
      },
    });
  for (const size of [1, 4, 17, agyOrderBody.length]) {
    const order = await run(splitEvery(agyOrderBody, size));
    const kinds = order.output.content.map((b) => b.type).join(",");
    assert(kinds === "text,toolCall", `agy frame order (chunk ${size}): blocks ${kinds}`);
    const first = order.output.content[0] as { text?: string };
    assert(first.text === "I will run it.", `agy frame order (chunk ${size}): text`);
    assert(order.output.stopReason === "toolUse", `agy frame order (chunk ${size}): stopReason`);
  }

  // A signature-only empty text part still belongs to the block it closes.
  const signatureTail =
    sse({ response: { candidates: [{ content: { parts: [{ text: "answer" }] } }] } }) +
    sse({
      response: {
        candidates: [
          {
            content: { parts: [{ text: "", thoughtSignature: "sig-text" }] },
            finishReason: "STOP",
          },
        ],
      },
    });
  const signed = await run([signatureTail]);
  assert(
    signed.output.content.length === 1 && signed.output.content[0]?.type === "text",
    `signature tail keeps one text block, got ${signed.output.content.length}`,
  );
  assert(
    (signed.output.content[0] as { textSignature?: string }).textSignature === "sig-text",
    "signature tail attaches the signature to the text block",
  );

  console.log(`stream SSE: ${sizes.length} chunk-boundary cases passed`);
}

void main();
