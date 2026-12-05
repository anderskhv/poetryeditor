import { afterEach, describe, expect, it, vi } from 'vitest';
import { onRequestPost } from '../../../functions/api/anthropic';
import { extractResponseText, REFUSAL_MESSAGE } from '../anthropicClient';
import { streamCoachingMessage } from '../editorApi';

vi.mock('../../lib/supabase', () => ({ supabase: null }));
vi.mock('../editorStorage', () => ({ getLocalApiKey: () => null }));

const env = {
  ANTHROPIC_API_KEY: 'platform',
  SUPABASE_URL: '',
  SUPABASE_SERVICE_ROLE_KEY: '',
  GUEST_COOKIE_SECRET: '',
};

function proxyRequest(body: Record<string, unknown>) {
  return {
    request: new Request('https://poetryeditor.com/api/anthropic', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-byok-key': 'byok' },
      body: JSON.stringify(body),
    }),
    env,
    waitUntil: () => {},
  };
}

function sse(events: unknown[]): Response {
  const text = events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('');
  return new Response(text, { status: 200 });
}

afterEach(() => vi.unstubAllGlobals());

describe('anthropic proxy model handling', () => {
  it('rewrites a retired model id to its replacement before forwarding', async () => {
    const upstream = vi.fn(async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify({ content: [] }), { status: 200 }));
    vi.stubGlobal('fetch', upstream);

    const res = await onRequestPost(proxyRequest({
      model: 'claude-sonnet-4-5-20250929',
      max_tokens: 16384,
      messages: [{ role: 'user', content: 'hi' }],
    }));

    expect(res.status).toBe(200);
    const sent = JSON.parse(upstream.mock.calls[0][1].body as string);
    expect(sent.model).toBe('claude-sonnet-5-5');
    expect(sent.max_tokens).toBe(8192);
  });

  it('forwards current models with their effort setting and rejects unknown ones', async () => {
    const upstream = vi.fn(async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify({ content: [] }), { status: 200 }));
    vi.stubGlobal('fetch', upstream);

    await onRequestPost(proxyRequest({
      model: 'claude-haiku-5-5',
      max_tokens: 2048,
      output_config: { effort: 'low' },
      messages: [{ role: 'user', content: 'hi' }],
    }));
    const sent = JSON.parse(upstream.mock.calls[0][1].body as string);
    expect(sent.model).toBe('claude-haiku-5-5');
    expect(sent.output_config).toEqual({ effort: 'low' });

    const rejected = await onRequestPost(proxyRequest({
      model: 'claude-opus-5-5',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hi' }],
    }));
    expect(rejected.status).toBe(400);
  });
});

describe('extractResponseText', () => {
  it('reads text blocks that follow a thinking block', () => {
    expect(extractResponseText({
      stop_reason: 'end_turn',
      content: [
        { type: 'thinking' },
        { type: 'text', text: 'The volta ' },
        { type: 'text', text: 'lands late.' },
      ],
    })).toBe('The volta lands late.');
  });

  it('throws when the model declined', () => {
    expect(() => extractResponseText({ stop_reason: 'refusal', content: [] })).toThrow(REFUSAL_MESSAGE);
  });
});

describe('streamCoachingMessage', () => {
  function run(events: unknown[]) {
    vi.stubGlobal('fetch', vi.fn(async () => sse(events)));
    const callbacks = { onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(), onUsage: vi.fn() };
    return streamCoachingMessage('system', [{ role: 'user', content: 'hi' }], callbacks).then(() => callbacks);
  }

  it('skips thinking deltas and delivers the text', async () => {
    const callbacks = await run([
      { type: 'message_start', message: { usage: { input_tokens: 10 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'x' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hello' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } },
      { type: 'message_stop' },
    ]);
    expect(callbacks.onDone).toHaveBeenCalledWith('Hello');
    expect(callbacks.onUsage).toHaveBeenCalledWith({ model: 'claude-sonnet-5-5', inputTokens: 10, outputTokens: 7 });
    expect(callbacks.onError).not.toHaveBeenCalled();
  });

  it('reports a refusal instead of an empty reply', async () => {
    const callbacks = await run([
      { type: 'message_start', message: { usage: { input_tokens: 10 } } },
      { type: 'message_delta', delta: { stop_reason: 'refusal' }, usage: { output_tokens: 0 } },
      { type: 'message_stop' },
    ]);
    expect(callbacks.onDone).not.toHaveBeenCalled();
    expect(callbacks.onError).toHaveBeenCalledWith(new Error(REFUSAL_MESSAGE));
  });
});
