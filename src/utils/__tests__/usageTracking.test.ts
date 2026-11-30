import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SupabaseClient, User } from '@supabase/supabase-js';

vi.mock('../editorStorage', () => ({ getLocalApiKey: () => null }));

import { recordUsage } from '../usageTracking';

describe('usage tracking', () => {
  it('does not write signed-in usage from the browser (the proxy records it)', async () => {
    const from = vi.fn();
    const supabase = { from } as unknown as SupabaseClient;
    const user = { id: 'user-1' } as User;

    await recordUsage(user, supabase, 'claude-sonnet-4-5-20250929', 10_000, 2_000);

    expect(from).not.toHaveBeenCalled();
  });

  it('keeps the proxy as the writer of editor_usage', () => {
    const proxy = readFileSync(resolve('functions/api/anthropic.ts'), 'utf8');
    expect(proxy).toMatch(/rest\/v1\/editor_usage`, \{\s*method: 'POST'/);
  });

  it('describes the cap as a free allowance, not a charge', () => {
    const proxy = readFileSync(resolve('functions/api/anthropic.ts'), 'utf8');
    expect(proxy).toContain("You've used this month's free AI allowance. It renews on the 1st.");
    expect(proxy).not.toContain('Monthly cap reached');
  });
});
