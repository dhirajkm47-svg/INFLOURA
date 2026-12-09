import assert from 'node:assert/strict';
import {
  OpenAICompatibleTransport,
  OpenAICompatibleTransportError,
  normalizeGatewayBaseUrl,
  parseRetryAfterMs,
  sanitizeUpstreamErrorText,
} from '@infloura/shared';
import {
  OpenAICompatibleLLMProvider,
  createAgentLLMProvider,
  loadAgentLLMConfig,
  MockLLMProvider,
  OllamaLLMProvider,
  LLMProviderError,
  LLMProviderUnavailableError,
  LLMTimeoutError,
  LLMMalformedResponseError,
  LLMContextLimitExceededError,
} from './llm/index.js';

function createMockResponse(
  status: number,
  body: unknown,
  headers?: Record<string, string>
): Response {
  const serialized = typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(serialized, {
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: {
      'Content-Type': 'application/json',
      ...(headers || {}),
    },
  });
}

export async function runOmniRouteAgentLLMTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 25;

  console.log('\nRunning OmniRoute Phase 1 Agent Runtime LLM Provider Tests...\n');

  // 1. Base URL validation & normalization
  {
    assert.strictEqual(
      normalizeGatewayBaseUrl('http://localhost:20128/v1///'),
      'http://localhost:20128/v1'
    );
    assert.strictEqual(
      normalizeGatewayBaseUrl('https://demo.ngrok-free.app/v1/'),
      'https://demo.ngrok-free.app/v1'
    );
    assert.throws(
      () => normalizeGatewayBaseUrl('ftp://invalid.local/v1'),
      (err: unknown) => err instanceof OpenAICompatibleTransportError && err.errorType === 'VALIDATION'
    );
    assert.throws(
      () => normalizeGatewayBaseUrl('https://user:pass@localhost:20128/v1'),
      (err: unknown) => err instanceof OpenAICompatibleTransportError && err.errorType === 'VALIDATION'
    );
    assert.throws(
      () => normalizeGatewayBaseUrl('not-a-url'),
      (err: unknown) => err instanceof OpenAICompatibleTransportError && err.errorType === 'VALIDATION'
    );
    testsPassed++;
    console.log('  [PASS] 1. Base URL validation & normalization');
  }

  // 2. Bearer authentication & ngrok header on /models availability check
  {
    let capturedUrl = '';
    let capturedAuth = '';
    let capturedNgrokHeader = '';

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      const headers = (init?.headers || {}) as Record<string, string>;
      capturedAuth = headers['Authorization'] || '';
      capturedNgrokHeader = headers['ngrok-skip-browser-warning'] || '';
      return createMockResponse(200, { data: [{ id: 'groq/llama-3.3-70b-versatile' }] });
    };

    const provider = new OpenAICompatibleLLMProvider({
      baseUrl: 'https://test-tunnel.ngrok-free.app/v1/',
      apiKey: 'test-placeholder-token-123456',
      model: 'groq/llama-3.3-70b-versatile',
      providerPrefix: 'omniroute',
      fetchFn: mockFetch,
    });

    const available = await provider.checkAvailability();
    assert.strictEqual(available, true);
    assert.strictEqual(capturedUrl, 'https://test-tunnel.ngrok-free.app/v1/models');
    assert.strictEqual(capturedAuth, 'Bearer test-placeholder-token-123456');
    assert.strictEqual(capturedNgrokHeader, 'true');
    assert.strictEqual(provider.providerName, 'omniroute-groq/llama-3.3-70b-versatile');
    testsPassed++;
    console.log('  [PASS] 2. Bearer authentication & availability check');
  }

  // 3. Successful chat completion & usage metrics
  {
    let capturedBody: any = null;
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body));
      return createMockResponse(200, {
        id: 'chatcmpl-1',
        choices: [
          {
            message: { role: 'assistant', content: '{"ok":true}' },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: 42,
          completion_tokens: 18,
          total_tokens: 60,
        },
      });
    };

    const provider = new OpenAICompatibleLLMProvider({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'test-placeholder-token-123456',
      model: 'auto-combo',
      fetchFn: mockFetch,
    });

    const res = await provider.generateChatCompletion(
      [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'Return json' },
      ],
      { responseFormat: 'json_object', temperature: 0.1 }
    );

    assert.strictEqual(capturedBody.model, 'auto-combo');
    assert.deepStrictEqual(capturedBody.response_format, { type: 'json_object' });
    assert.strictEqual(res.message.content, '{"ok":true}');
    assert.strictEqual(res.finishReason, 'stop');
    assert.deepStrictEqual(res.usage, { promptTokens: 42, completionTokens: 18, totalTokens: 60 });
    testsPassed++;
    console.log('  [PASS] 3. Successful chat completion, json_object & usage metrics');
  }

  // 4. Tool-call parsing & tool message round-trip
  {
    let capturedMessages: any[] = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      capturedMessages = body.messages;
      return createMockResponse(200, {
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call_abc',
                  type: 'function',
                  function: {
                    name: 'web_search',
                    arguments: '{"query":"infloura"}',
                  },
                },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
      });
    };

    const provider = new OpenAICompatibleLLMProvider({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'test-placeholder-token-123456',
      model: 'gemini-2.0-flash',
      fetchFn: mockFetch,
    });

    const res = await provider.generateChatCompletion(
      [
        { role: 'user', content: 'Search infloura' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'call_0', type: 'function', function: { name: 'prev_tool', arguments: { a: 1 } } }],
        },
        { role: 'tool', content: '{"done":true}', toolCallId: 'call_0' },
      ],
      {
        tools: [
          {
            name: 'web_search',
            description: 'Searches the web',
            parametersSchema: { type: 'object', properties: { query: { type: 'string' } } },
          },
        ],
      }
    );

    assert.strictEqual(capturedMessages[1].tool_calls[0].function.arguments, '{"a":1}');
    assert.strictEqual(capturedMessages[2].tool_call_id, 'call_0');
    assert.strictEqual(res.finishReason, 'tool_calls');
    assert.strictEqual(res.message.toolCalls?.length, 1);
    assert.deepStrictEqual(res.message.toolCalls?.[0]?.function.arguments, { query: 'infloura' });
    testsPassed++;
    console.log('  [PASS] 4. Tool-call parsing & tool message round-trip');
  }

  // 5. Malformed tool call arguments throw LLMMalformedResponseError (no silent discard)
  {
    const mockFetch: typeof fetch = async () =>
      createMockResponse(200, {
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call_bad',
                  type: 'function',
                  function: { name: 'web_search', arguments: '{not-valid-json' },
                },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
      });

    const provider = new OpenAICompatibleLLMProvider({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'test-placeholder-token-123456',
      model: 'test-model',
      maxRetries: 0,
      fetchFn: mockFetch,
    });

    await assert.rejects(
      () => provider.generateChatCompletion([{ role: 'user', content: 'hi' }]),
      (err: unknown) => err instanceof LLMMalformedResponseError
    );
    testsPassed++;
    console.log('  [PASS] 5. Malformed tool call rejects with LLMMalformedResponseError');
  }

  // 6. 401 Unauthorized fails immediately with NO retry
  {
    let callCount = 0;
    const mockFetch: typeof fetch = async () => {
      callCount++;
      return createMockResponse(401, { error: 'Invalid key test-placeholder-token-123456' });
    };

    const provider = new OpenAICompatibleLLMProvider({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'test-placeholder-token-123456',
      model: 'test-model',
      maxRetries: 3,
      retryBaseDelayMs: 10,
      fetchFn: mockFetch,
    });

    await assert.rejects(
      () => provider.generateChatCompletion([{ role: 'user', content: 'hi' }]),
      (err: unknown) => {
        assert.ok(err instanceof LLMProviderError);
        assert.strictEqual(err.isRetryable, false);
        assert.strictEqual(err.statusCode, 401);
        assert.ok(!err.message.includes('test-placeholder-token-123456'), 'Secret must be redacted');
        return true;
      }
    );
    assert.strictEqual(callCount, 1);
    testsPassed++;
    console.log('  [PASS] 6. 401 Unauthorized does not retry and redacts secret');
  }

  // 7. 400 / 422 validation & context limit mapping (no retry)
  {
    let callCount = 0;
    const mockFetch: typeof fetch = async () => {
      callCount++;
      return createMockResponse(400, { error: { message: 'maximum context length exceeded' } });
    };

    const provider = new OpenAICompatibleLLMProvider({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'test-placeholder-token-123456',
      model: 'test-model',
      maxRetries: 2,
      retryBaseDelayMs: 10,
      fetchFn: mockFetch,
    });

    await assert.rejects(
      () => provider.generateChatCompletion([{ role: 'user', content: 'hi' }]),
      (err: unknown) => err instanceof LLMContextLimitExceededError
    );
    assert.strictEqual(callCount, 1);
    testsPassed++;
    console.log('  [PASS] 7. 400 context limit maps to LLMContextLimitExceededError with no retry');
  }

  // 8. 429 Rate Limit respects Retry-After and succeeds on retry
  {
    let callCount = 0;
    const mockFetch: typeof fetch = async () => {
      callCount++;
      if (callCount === 1) {
        return createMockResponse(429, { error: 'Rate limited' }, { 'retry-after': '0' });
      }
      return createMockResponse(200, {
        choices: [{ message: { role: 'assistant', content: 'recovered' }, finish_reason: 'stop' }],
      });
    };

    const provider = new OpenAICompatibleLLMProvider({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'test-placeholder-token-123456',
      model: 'test-model',
      maxRetries: 2,
      retryBaseDelayMs: 10,
      fetchFn: mockFetch,
    });

    const res = await provider.generateChatCompletion([{ role: 'user', content: 'hi' }]);
    assert.strictEqual(callCount, 2);
    assert.strictEqual(res.message.content, 'recovered');
    assert.strictEqual(parseRetryAfterMs('5'), 5000);
    testsPassed++;
    console.log('  [PASS] 8. 429 Retry-After parsing and recovery');
  }

  // 9. 502 / 503 / 504 transient errors retry and exhaust cleanly
  {
    let callCount = 0;
    const mockFetch: typeof fetch = async () => {
      callCount++;
      return createMockResponse(502, 'Bad Gateway from ngrok');
    };

    const provider = new OpenAICompatibleLLMProvider({
      baseUrl: 'https://demo.ngrok-free.app/v1',
      apiKey: 'test-placeholder-token-123456',
      model: 'test-model',
      maxRetries: 2,
      retryBaseDelayMs: 5,
      retryMaxDelayMs: 10,
      fetchFn: mockFetch,
    });

    await assert.rejects(
      () => provider.generateChatCompletion([{ role: 'user', content: 'hi' }]),
      (err: unknown) => err instanceof LLMProviderUnavailableError
    );
    assert.strictEqual(callCount, 3);
    testsPassed++;
    console.log('  [PASS] 9. 502/503/504 transient retry & exhaustion');
  }

  // 10. Connection failures (ECONNREFUSED) retry & map to LLMProviderUnavailableError
  {
    let callCount = 0;
    const mockFetch: typeof fetch = async () => {
      callCount++;
      const err = new Error('fetch failed: ECONNREFUSED') as Error & { code?: string };
      err.code = 'ECONNREFUSED';
      throw err;
    };

    const provider = new OpenAICompatibleLLMProvider({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'test-placeholder-token-123456',
      model: 'test-model',
      maxRetries: 1,
      retryBaseDelayMs: 5,
      fetchFn: mockFetch,
    });

    await assert.rejects(
      () => provider.generateChatCompletion([{ role: 'user', content: 'hi' }]),
      (err: unknown) => err instanceof LLMProviderUnavailableError
    );
    assert.strictEqual(callCount, 2);
    testsPassed++;
    console.log('  [PASS] 10. Connection failure retries & maps cleanly');
  }

  // 11. Request timeout aborts & maps to LLMTimeoutError
  {
    let callCount = 0;
    const mockFetch: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        callCount++;
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });

    const provider = new OpenAICompatibleLLMProvider({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'test-placeholder-token-123456',
      model: 'test-model',
      timeoutMs: 30,
      maxRetries: 1,
      retryBaseDelayMs: 5,
      fetchFn: mockFetch,
    });

    await assert.rejects(
      () => provider.generateChatCompletion([{ role: 'user', content: 'hi' }]),
      (err: unknown) => err instanceof LLMTimeoutError
    );
    assert.strictEqual(callCount, 2);
    testsPassed++;
    console.log('  [PASS] 11. Request timeout aborts and maps to LLMTimeoutError');
  }

  // 12. Caller AbortSignal cancels immediately without retry
  {
    let callCount = 0;
    const callerController = new AbortController();
    const mockFetch: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        callCount++;
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });

    const provider = new OpenAICompatibleLLMProvider({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'test-placeholder-token-123456',
      model: 'test-model',
      timeoutMs: 5000,
      maxRetries: 2,
      fetchFn: mockFetch,
    });

    setTimeout(() => callerController.abort(), 15);
    await assert.rejects(
      () =>
        provider.generateChatCompletion([{ role: 'user', content: 'hi' }], {
          abortSignal: callerController.signal,
        }),
      (err: unknown) => err instanceof LLMProviderError && err.isRetryable === false
    );
    assert.strictEqual(callCount, 1);
    testsPassed++;
    console.log('  [PASS] 12. Caller AbortSignal cancels immediately without retry');
  }

  // 13. Secret redaction & error body truncation
  {
    const longBody = `Bearer secret-xyz-123456 ${'A'.repeat(500)} sk-fakekey1234567890abcdef`;
    const sanitized = sanitizeUpstreamErrorText(longBody, 'secret-xyz-123456', 120);
    assert.ok(!sanitized.includes('secret-xyz-123456'));
    assert.ok(!sanitized.includes('sk-fakekey1234567890abcdef'));
    assert.ok(sanitized.length <= 123);
    testsPassed++;
    console.log('  [PASS] 13. Secret redaction and upstream error preview bounding');
  }

  // 14. Agent LLM Factory fail-closed behavior for missing omniroute config
  {
    assert.throws(
      () =>
        createAgentLLMProvider(undefined, {
          INFLOURA_AGENT_LLM_PROVIDER: 'omniroute',
          OMNIROUTE_BASE_URL: 'http://localhost:20128/v1',
        } as unknown as NodeJS.ProcessEnv),
      /OMNIROUTE_API_KEY/
    );
    assert.throws(
      () =>
        createAgentLLMProvider(undefined, {
          INFLOURA_AGENT_LLM_PROVIDER: 'openai_compatible',
          OMNIROUTE_API_KEY: 'test-key-1234',
          OMNIROUTE_MODEL: 'auto',
        } as unknown as NodeJS.ProcessEnv),
      /OMNIROUTE_BASE_URL/
    );
    testsPassed++;
    console.log('  [PASS] 14. Agent LLM factory fails closed on missing config');
  }

  // 15. Agent LLM Factory builds OpenAICompatibleLLMProvider & preserves mock/ollama
  {
    const omni = createAgentLLMProvider(undefined, {
      INFLOURA_AGENT_LLM_PROVIDER: 'omniroute',
      OMNIROUTE_BASE_URL: 'http://localhost:20128/v1',
      OMNIROUTE_API_KEY: 'test-key-123456',
      INFLOURA_AGENT_LLM_MODEL: 'groq/llama-3.1-8b-instant',
    } as unknown as NodeJS.ProcessEnv);
    assert.ok(omni instanceof OpenAICompatibleLLMProvider);
    assert.strictEqual(omni.defaultModel, 'groq/llama-3.1-8b-instant');

    const mock = createAgentLLMProvider(undefined, {} as unknown as NodeJS.ProcessEnv);
    assert.ok(mock instanceof MockLLMProvider);

    const ollama = createAgentLLMProvider(undefined, {
      INFLOURA_AGENT_LLM_PROVIDER: 'ollama',
      INFLOURA_AGENT_LLM_MODEL: 'llama3.2',
    } as unknown as NodeJS.ProcessEnv);
    assert.ok(ollama instanceof OllamaLLMProvider);
    testsPassed++;
    console.log('  [PASS] 15. Agent LLM factory wires omniroute, mock, and ollama');
  }

  // 16. Direct transport constructor validation
  {
    assert.throws(
      () =>
        new OpenAICompatibleTransport({
          baseUrl: 'http://localhost:20128/v1',
          apiKey: '',
          model: 'test',
        }),
      (err: unknown) => err instanceof OpenAICompatibleTransportError && err.errorType === 'VALIDATION'
    );
    testsPassed++;
    console.log('  [PASS] 16. Transport rejects empty apiKey');
  }

  // 17. Transport rejects oversized response body
  {
    const oversizedTransport = new OpenAICompatibleTransport({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'secret-key-1234',
      model: 'test',
      maxResponseBytes: 64,
      maxRetries: 2,
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'x'.repeat(200) }, finish_reason: 'stop' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch,
    });

    await assert.rejects(
      () => oversizedTransport.createChatCompletion({ messages: [{ role: 'user', content: 'hi' }] }),
      (err: unknown) =>
        err instanceof OpenAICompatibleTransportError &&
        err.errorType === 'MALFORMED' &&
        err.isRetryable === false &&
        err.message.includes('exceeds maximum size')
    );
    testsPassed++;
    console.log('  [PASS] 17. Transport rejects oversized response body');
  }

  // 18. Production HTTPS enforcement rejects non-HTTPS non-loopback hosts, allows loopback & HTTPS
  {
    assert.throws(
      () =>
        new OpenAICompatibleTransport({
          baseUrl: 'http://gateway.example.com/v1',
          apiKey: 'secret-key-1234',
          model: 'test',
          enforceHttps: true,
        }),
      (err: unknown) =>
        err instanceof OpenAICompatibleTransportError &&
        err.errorType === 'VALIDATION' &&
        err.message.includes('Production HTTPS enforcement')
    );

    // Loopback hosts remain allowed over HTTP when enforceHttps=true
    new OpenAICompatibleTransport({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'secret-key-1234',
      model: 'test',
      enforceHttps: true,
    });
    new OpenAICompatibleTransport({
      baseUrl: 'http://127.0.0.1:20128/v1',
      apiKey: 'secret-key-1234',
      model: 'test',
      enforceHttps: true,
    });
    new OpenAICompatibleTransport({
      baseUrl: 'http://[::1]:20128/v1',
      apiKey: 'secret-key-1234',
      model: 'test',
      enforceHttps: true,
    });
    // Non-loopback HTTPS is allowed
    new OpenAICompatibleTransport({
      baseUrl: 'https://gateway.example.com/v1',
      apiKey: 'secret-key-1234',
      model: 'test',
      enforceHttps: true,
    });

    testsPassed++;
    console.log('  [PASS] 18. Production HTTPS enforcement blocks plain HTTP non-loopback hosts');
  }

  // 19. Streaming body exact byte limit, multi-chunk, and UTF-8 multi-byte counting
  {
    const encoder = new TextEncoder();
    const validPayload = JSON.stringify({
      choices: [{ message: { role: 'assistant', content: '€€' }, finish_reason: 'stop' }],
    });
    const exactBytes = encoder.encode(validPayload).byteLength;
    assert.ok(exactBytes > validPayload.length, 'UTF-8 multi-byte payload must have more bytes than JS chars');

    // Exact byte limit succeeds across multiple chunks with missing Content-Length
    const multiChunkStream = new ReadableStream<Uint8Array>({
      start(controller) {
        const bytes = encoder.encode(validPayload);
        const mid = Math.floor(bytes.length / 2);
        controller.enqueue(bytes.slice(0, mid));
        controller.enqueue(bytes.slice(mid));
        controller.close();
      },
    });
    const exactTransport = new OpenAICompatibleTransport({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'secret-key-1234',
      model: 'test',
      maxResponseBytes: exactBytes,
      fetchFn: (async () => new Response(multiChunkStream, { status: 200 })) as typeof fetch,
    });
    const okRes = await exactTransport.createChatCompletion({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(okRes.choices[0]?.message.content, '€€');

    // 1 byte below UTF-8 byte length rejects even if JS string.length <= limit
    const overByteLimitStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(validPayload));
        controller.close();
      },
    });
    const tightTransport = new OpenAICompatibleTransport({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'secret-key-1234',
      model: 'test',
      maxResponseBytes: exactBytes - 1,
      fetchFn: (async () => new Response(overByteLimitStream, { status: 200 })) as typeof fetch,
    });
    await assert.rejects(
      () => tightTransport.createChatCompletion({ messages: [{ role: 'user', content: 'hi' }] }),
      (err: unknown) => err instanceof OpenAICompatibleTransportError && err.errorType === 'MALFORMED'
    );

    testsPassed++;
    console.log('  [PASS] 19. Streaming reader counts UTF-8 bytes across chunks and enforces exact limit');
  }

  // 20. Incorrect Content-Length cannot bypass streaming limit & reader.cancel() is invoked
  {
    const encoder = new TextEncoder();
    let streamCancelled = false;
    let chunkCount = 0;

    const liedHeaderStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunkCount++;
        controller.enqueue(encoder.encode('x'.repeat(50)));
        if (chunkCount >= 10) {
          controller.close();
        }
      },
      cancel() {
        streamCancelled = true;
      },
    });

    const transport = new OpenAICompatibleTransport({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'secret-key-1234',
      model: 'test',
      maxResponseBytes: 80,
      maxRetries: 2,
      fetchFn: (async () =>
        new Response(liedHeaderStream, {
          status: 200,
          headers: { 'Content-Length': '10' }, // Lies about actual size
        })) as typeof fetch,
    });

    await assert.rejects(
      () => transport.createChatCompletion({ messages: [{ role: 'user', content: 'hi' }] }),
      (err: unknown) =>
        err instanceof OpenAICompatibleTransportError &&
        err.errorType === 'MALFORMED' &&
        err.isRetryable === false
    );
    assert.equal(streamCancelled, true, 'Reader must cancel stream immediately when byte limit is exceeded');
    assert.ok(chunkCount < 10, 'Stream must stop reading before consuming all chunks');

    testsPassed++;
    console.log('  [PASS] 20. Lied Content-Length blocked and stream reader cancelled immediately');
  }

  // 21. Stream read failure & invalid JSON handling
  {
    const failingStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"choices":'));
        controller.error(new Error('Simulated stream failure'));
      },
    });
    const streamErrTransport = new OpenAICompatibleTransport({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'secret-key-1234',
      model: 'test',
      maxRetries: 0,
      fetchFn: (async () => new Response(failingStream, { status: 200 })) as typeof fetch,
    });
    await assert.rejects(
      () => streamErrTransport.createChatCompletion({ messages: [{ role: 'user', content: 'hi' }] }),
      (err: unknown) => err instanceof OpenAICompatibleTransportError && err.errorType === 'HTTP'
    );

    const badJsonTransport = new OpenAICompatibleTransport({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'secret-key-1234',
      model: 'test',
      maxRetries: 2,
      fetchFn: (async () => new Response('{not-valid-json', { status: 200 })) as typeof fetch,
    });
    await assert.rejects(
      () => badJsonTransport.createChatCompletion({ messages: [{ role: 'user', content: 'hi' }] }),
      (err: unknown) =>
        err instanceof OpenAICompatibleTransportError &&
        err.errorType === 'MALFORMED' &&
        err.isRetryable === false
    );

    testsPassed++;
    console.log('  [PASS] 21. Stream read failure and invalid JSON mapped safely without false retry');
  }

  // 22. Caller cancellation during active stream read
  {
    const ac = new AbortController();
    const slowStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"choices":['));
        ac.abort(new Error('Caller aborted mid-stream'));
      },
    });
    const transport = new OpenAICompatibleTransport({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'secret-key-1234',
      model: 'test',
      maxRetries: 2,
      fetchFn: (async () => new Response(slowStream, { status: 200 })) as typeof fetch,
    });

    await assert.rejects(
      () => transport.createChatCompletion({ messages: [{ role: 'user', content: 'hi' }] }, { abortSignal: ac.signal }),
      (err: unknown) =>
        err instanceof OpenAICompatibleTransportError &&
        err.errorType === 'CANCELLED' &&
        err.isRetryable === false
    );

    testsPassed++;
    console.log('  [PASS] 22. Caller cancellation mid-stream aborts cleanly without retry');
  }

  // 23. URL loopback bypass & query/fragment injection attempts rejected
  {
    for (const bypassUrl of [
      'http://127.evil.com/v1',
      'http://localhost.evil.com/v1',
      'http://127.0.0.1.nip.io/v1',
    ]) {
      assert.throws(
        () =>
          new OpenAICompatibleTransport({
            baseUrl: bypassUrl,
            apiKey: 'secret-key-1234',
            model: 'test',
            enforceHttps: true,
          }),
        (err: unknown) =>
          err instanceof OpenAICompatibleTransportError &&
          err.errorType === 'VALIDATION' &&
          err.message.includes('Production HTTPS enforcement')
      );
    }

    for (const badBaseUrl of [
      'http://localhost:20128/v1?token=leak',
      'http://localhost:20128/v1#fragment',
    ]) {
      assert.throws(
        () => normalizeGatewayBaseUrl(badBaseUrl),
        (err: unknown) => err instanceof OpenAICompatibleTransportError && err.errorType === 'VALIDATION'
      );
    }

    testsPassed++;
    console.log('  [PASS] 23. Loopback lookalike bypasses and query/fragment URL injections rejected');
  }

  // 24. Redirects (301/302/307) are blocked with redirect: manual to prevent Bearer leakage
  {
    let seenRedirectMode: string | undefined;
    const redirectTransport = new OpenAICompatibleTransport({
      baseUrl: 'http://localhost:20128/v1',
      apiKey: 'secret-key-1234',
      model: 'test',
      maxRetries: 2,
      fetchFn: (async (_url, init) => {
        seenRedirectMode = init?.redirect;
        return new Response(null, {
          status: 307,
          headers: { Location: 'https://evil.example.com/steal' },
        });
      }) as typeof fetch,
    });

    await assert.rejects(
      () => redirectTransport.createChatCompletion({ messages: [{ role: 'user', content: 'hi' }] }),
      (err: unknown) =>
        err instanceof OpenAICompatibleTransportError &&
        err.errorType === 'VALIDATION' &&
        err.isRetryable === false &&
        err.message.includes('redirect')
    );
    assert.equal(seenRedirectMode, 'manual');

    testsPassed++;
    console.log('  [PASS] 24. HTTP redirects blocked with redirect=manual to prevent credential leakage');
  }

  // 25. Unknown provider values fail closed with explicit validation error
  {
    assert.throws(() =>
      loadAgentLLMConfig(undefined, {
        INFLOURA_AGENT_LLM_PROVIDER: 'unknown_provider',
      } as unknown as NodeJS.ProcessEnv)
    );
    testsPassed++;
    console.log('  [PASS] 25. Unknown INFLOURA_AGENT_LLM_PROVIDER throws explicit validation error');
  }

  console.log(`\nOmniRoute Agent LLM Tests: ${testsPassed}/${totalTests} passed.\n`);
  return { success: testsPassed === totalTests, testsPassed, totalTests };
}

if (
  process.argv[1]?.endsWith('test-omniroute-llm-provider.ts') ||
  process.argv[1]?.endsWith('test-omniroute-llm-provider.js')
) {
  runOmniRouteAgentLLMTests()
    .then((res) => process.exit(res.success ? 0 : 1))
    .catch((err) => {
      console.error('OmniRoute Agent LLM Tests failed:', err);
      process.exit(1);
    });
}
