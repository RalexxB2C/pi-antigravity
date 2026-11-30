import strictAssert from "node:assert/strict";
import {
  type SearchResult,
  buildSearchRequest,
  formatSearchResult,
  parseSearchCommandArgs,
  parseSearchResponse,
  DEFAULT_SEARCH_MODEL,
  SEARCH_MODEL_FALLBACKS,
  SEARCH_SYSTEM_INSTRUCTION,
} from "../src/search/index.js";

/** Abort the run with a message. */
function fail(message: string): never {
  throw new Error(message);
}

/** Fail the run when an assertion does not hold. */
function assert(condition: unknown, message: string): void {
  if (!condition) fail(`FAILED: ${message}`);
}

/** Cover the request shape, the byte-safe citations, and the legacy response shapes. */
async function main() {
  // 1. parseSearchCommandArgs
  const simple = parseSearchCommandArgs("mimo 2.6 release date");
  assert(simple.query === "mimo 2.6 release date", "simple query parsed");
  assert(simple.urls === undefined, "urls undefined by default");

  const withFlags = parseSearchCommandArgs(
    "--url https://example.com/doc1 --url https://example.com/doc2 deep dive on specs",
  );
  assert(withFlags.query === "deep dive on specs", "query after flags");
  assert(Array.isArray(withFlags.urls) && withFlags.urls.length === 2, "urls parsed");
  assert(withFlags.urls?.[0] === "https://example.com/doc1", "first url");
  assert(withFlags.urls?.[1] === "https://example.com/doc2", "second url");

  // 2. buildSearchRequest: the wire shape of agy 1.5.20's search turn.
  const AGY_SEARCH_INSTRUCTION =
    "You are a search engine bot. You will be given a query from a user. Your task is to search the web for relevant information that will help the user. You MUST perform a web search. Do not respond or interact with the user, please respond as if they typed the query into a search bar.";
  const AGY_SEARCH_TOOLS = [
    {
      googleSearch: {
        enhancedContent: {
          imageSearch: {
            maxResultCount: 5,
          },
        },
      },
    },
  ];

  type SearchRequestBody = {
    contents: Array<{ role: string; parts: Array<{ text: string }> }>;
    systemInstruction: { role: string; parts: Array<{ text: string }> };
    tools: unknown[];
    generationConfig: unknown;
    labels?: unknown;
    sessionId?: unknown;
  };

  const req = buildSearchRequest(
    {
      query: "compare models",
      instruction: "focus on benchmarks",
      urls: ["https://benchmark.org"],
      thinking: true,
    },
    DEFAULT_SEARCH_MODEL,
    "test-project-123",
  );

  strictAssert.deepEqual(
    Object.keys(req),
    ["project", "request", "model", "userAgent", "requestType"],
    "envelope key order matches agy",
  );
  assert(req.project === "test-project-123", "projectId set");
  assert(req.model === DEFAULT_SEARCH_MODEL, "model matches default");
  assert(DEFAULT_SEARCH_MODEL === "gemini-3.5-flash-lite", "default search model is flash lite");
  assert(
    SEARCH_MODEL_FALLBACKS.join(",") === "gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3-flash",
    "search fallbacks",
  );
  assert(SEARCH_SYSTEM_INSTRUCTION === AGY_SEARCH_INSTRUCTION, "instruction is agy's bot prompt verbatim");
  assert(req.requestType === "web_search", "requestType is web_search");
  assert(req.userAgent === "antigravity", "userAgent set to antigravity");
  assert(!("requestId" in req), "requestId is absent, like agy");

  const requestBody = req.request as SearchRequestBody;
  strictAssert.deepEqual(
    Object.keys(requestBody),
    ["contents", "systemInstruction", "tools", "generationConfig"],
    "inner key order matches agy",
  );
  assert(!("labels" in requestBody), "labels absent from the search request");
  assert(!("sessionId" in requestBody), "sessionId absent from the search request");
  strictAssert.deepEqual(
    requestBody.systemInstruction,
    { role: "user", parts: [{ text: AGY_SEARCH_INSTRUCTION }] },
    "systemInstruction is one user part with agy's exact text",
  );
  strictAssert.deepEqual(
    requestBody.contents,
    [{ role: "user", parts: [{ text: "[Lead Agent Directive]: focus on benchmarks\n\nSearch Query: compare models\n\nURLs to analyze in detail:\nhttps://benchmark.org" }] }],
    "directive and URLs travel in the user content",
  );
  strictAssert.deepEqual(
    requestBody.tools,
    [...AGY_SEARCH_TOOLS, { urlContext: {} }],
    "agy search tool plus urlContext only when URLs are passed",
  );
  strictAssert.deepEqual(
    buildSearchRequest({ query: "clock.monotonic" }, DEFAULT_SEARCH_MODEL, "proj").request,
    {
      contents: [{ role: "user", parts: [{ text: "clock.monotonic" }] }],
      systemInstruction: { role: "user", parts: [{ text: AGY_SEARCH_INSTRUCTION }] },
      tools: AGY_SEARCH_TOOLS,
      generationConfig: { candidateCount: 1 },
    },
    "a plain query sends agy's tool set with no urlContext",
  );
  for (const model of SEARCH_MODEL_FALLBACKS) {
    const request = buildSearchRequest({ query: "capital of France" }, model, "proj");
    const body = request.request as SearchRequestBody;
    strictAssert.deepEqual(
      body.generationConfig,
      { candidateCount: 1 },
      "every fallback model sends candidateCount 1 and no thinking config",
    );
    assert(request.requestType === "web_search", `${model} fallback keeps web_search`);
  }

  // The captured agy response must still parse into sources and citations.
  const captured = parseSearchResponse({
    response: {
      candidates: [
        {
          content: {
            role: "model",
            parts: [
              {
                thoughtSignature: "Ep0BCpoBAVjVB3tUXvuYSscTbPRzqyrEig2WW7veNicag1Dru+PHYM3gvRDvYBXqFUpiY20utEIR6J6hIxsa//ujUeSNoQFMJHN/i6h4qPI5Q30/xFUREDmBnQXiYhPBLIbAa1VT6cxQjUGbkhHssuxXPgRz+Rl31O3LwRQXLi9W0jhcsEdEKNgCRuxPzbEYp7s+aC23A/VcDqPJWnFNdA==",
                text: "The current price of Bitcoin (BTC) is approximately **$58,900 to $59,400 USD**, fluctuating in real-time.",
              },
            ],
          },
          finishReason: "STOP",
          groundingMetadata: {
            webSearchQueries: ["Bitcoin price today USD", "current Bitcoin price in USD"],
            groundingChunks: [
              { web: { uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQGPVuskPjWPhXCwHr2M7ibScuriRFM1-wIqd0Vxw0feowau9iWmceR6jCcf1VGItKvXWFFU9rNKDsItWPzJNJa-dB_qD_HXvjgeSJPByNbyQDUZlU-zTc4E6g==", title: "crypto.com" } },
              { web: { uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQFFCTuhch-1UOhezaJ6xpVkPAHaTBsLZSKlQ1BT2QzIIV4bjpusSVPouuOOGLg-lqFSw1QZR1UpeSr6js8Y76rrtSz29FI_MvNkjFk8c0G7Ctu-V0KMYJ-XkDkdRQ==", title: "coinbase.com" } },
            ],
            groundingSupports: [
              {
                segment: {
                  endIndex: 104,
                  text: "The current price of Bitcoin (BTC) is approximately **$58,900 to $59,400 USD**, fluctuating in real-time",
                },
                groundingChunkIndices: [0, 1],
              },
            ],
          },
        },
      ],
      usageMetadata: { promptTokenCount: 69, candidatesTokenCount: 47, totalTokenCount: 116 },
      modelVersion: "gemini-3.5-flash-lite",
      responseId: "apgNa_PgN4SCkdUPhaiFiQc",
    },
    traceId: "d1eb5f1f26974e9c",
    metadata: {},
  });
  assert(captured.queries.length === 2, "captured response keeps both executed queries");
  strictAssert.deepEqual(
    captured.sources.map((source) => source.title),
    ["crypto.com", "coinbase.com"],
    "captured response yields both grounded sources",
  );
  strictAssert.deepEqual(captured.supports?.map((support) => support.sourceIndices), [[0, 1]], "captured support keeps both sources");
  assert(
    formatSearchResult(captured).includes("[1] [crypto.com](") &&
      formatSearchResult(captured).includes("[2] [coinbase.com]("),
    "captured response still produces inline citations",
  );

  // 3. parseSearchResponse
  const mockApiResponse = {
    response: {
      candidates: [
        {
          content: {
            role: "model",
            parts: [
              { thought: true, text: "Searching internal thoughts..." },
              { text: "MiMo-V2.6 was released on September 22, 2026." },
            ],
          },
          finishReason: "STOP",
          groundingMetadata: {
            webSearchQueries: ["mimo 2.6 release", "mimo specs"],
            groundingChunks: [
              {
                web: {
                  uri: "https://example.com/article",
                  title: "Example Article",
                },
              },
            ],
          },
        },
      ],
    },
  };

  const parsed = parseSearchResponse(mockApiResponse);
  assert(
    parsed.text === "MiMo-V2.6 was released on September 22, 2026.",
    "parsed text ignores thoughts",
  );
  assert(parsed.queries.length === 2 && parsed.queries[0] === "mimo 2.6 release", "queries extracted");
  assert(parsed.sources.length === 1 && parsed.sources[0]?.url === "https://example.com/article", "source url extracted");
  assert(parsed.sources[0]?.title === "Example Article", "source title extracted");

  // 4. formatSearchResult
  const markdown = formatSearchResult(parsed);
  assert(markdown.includes("MiMo-V2.6 was released on September 22, 2026."), "markdown contains text");
  assert(markdown.includes("### Sources"), "markdown contains English Sources heading");
  assert(markdown.includes("[Example Article](https://example.com/article)"), "markdown contains source link");
  assert(markdown.includes("*Search queries: `mimo 2.6 release`, `mimo specs`*"), "markdown contains English search queries label");

  // UTF-8 byte offsets, per-Part indices, skipped source chunks, and duplicate positions.
  const text = "日本語 clock. More.";
  const firstEnd = Buffer.byteLength("日本語 clock.");
  const grounded = parseSearchResponse({
    candidates: [{
      content: { parts: [
        { text: "First part." },
        { thought: true, text: "Hidden" },
        { text },
      ] },
      groundingMetadata: {
        groundingChunks: [
          { web: { uri: "https://example.com/a", title: "A" } },
          { other: {} },
          { web: { uri: "https://example.com/b", title: "B" } },
        ],
        groundingSupports: [
          { segment: { text: "First part.", endIndex: 11 }, groundingChunkIndices: [0] },
          { segment: { text: "日本語 clock.", endIndex: firstEnd, partIndex: 2 }, groundingChunkIndices: [0, 2, 99, -1, 0.5, "0"] },
          { segment: { text: "日本語 clock.", endIndex: firstEnd, partIndex: 2 }, groundingChunkIndices: [2, 0] },
          { segment: { text, endIndex: Buffer.byteLength(text), partIndex: 2 }, groundingChunkIndices: [2] },
          { segment: { text: "Hidden", endIndex: 6, partIndex: 1 }, groundingChunkIndices: [0] },
          { segment: { text: "Wrong", endIndex: 5, partIndex: 2 }, groundingChunkIndices: [0] },
          { segment: { text: "Too far", endIndex: 999, partIndex: 2 }, groundingChunkIndices: [0] },
          { segment: { text: "No offset" }, groundingChunkIndices: [0] },
          { segment: { text: "No web source", endIndex: 13 }, groundingChunkIndices: [1] },
          { segment: null, groundingChunkIndices: [0] },
        ],
      },
    }],
  });
  strictAssert.deepEqual(grounded.parts?.map(part => part.index), [0, 2]);
  strictAssert.deepEqual(grounded.sources.map(source => source.index), [0, 2]);
  strictAssert.deepEqual(grounded.supports?.[1]?.sourceIndices, [0, 2]);
  strictAssert.ok(!JSON.stringify(grounded).includes("Hidden"));
  const cited = formatSearchResult(grounded);
  // A source is linked in full the first time it is cited, so no bare `[n]` is left
  // unexplained, and overlapping supports collapse into one marker per claim.
  strictAssert.ok(
    cited.startsWith(
      `First part. [1] [A](https://example.com/a)\n\n${text} [1] [3] [B](https://example.com/b)`,
    ),
    `unexpected citation output: ${cited}`,
  );
  strictAssert.ok(cited.includes("- [3] [B](https://example.com/b)"));
  strictAssert.ok(!cited.includes("Hidden"));
  strictAssert.ok(!cited.includes("�"));
  strictAssert.ok(formatSearchResult({ ...grounded, text: "Edited answer" }).startsWith("Edited answer"));

  // The public formatter also rejects unknown source indices in caller-built results.
  strictAssert.equal(
    formatSearchResult({
      text: "Fact.",
      sources: [{ index: 2, title: "Source", url: "https://example.com" }],
      queries: [],
      supports: [{
        text: "Fact.",
        endIndex: 5,
        sourceIndices: [99, -1, 0.5, NaN, 2, 2],
      }],
    }),
    "Fact. [3] [Source](https://example.com)\n\n### Sources\n- [3] [Source](https://example.com)",
  );

  // Preserve formatting and types for callers using the original public shape.
  const legacy: SearchResult = {
    text: "Legacy result", sources: [{ title: "Source", url: "https://example.com" }], queries: [],
  };
  strictAssert.equal(
    formatSearchResult(legacy),
    "Legacy result\n\n### Sources\n- [Source](https://example.com)",
  );
  strictAssert.equal(formatSearchResult({ text: "No sources", sources: [], queries: [] }), "No sources");

  console.log("search grounding: existing requests, byte-safe citations, and legacy shapes passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
