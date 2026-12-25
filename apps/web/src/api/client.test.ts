// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useGame } from '../store/useGame.js';
import { ApiError, HttpApiClient } from './client.js';

afterEach(() => vi.unstubAllGlobals());

const answer = (status: number, body?: object) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body ? JSON.stringify(body) : null, { status })),
  );

describe('HttpApiClient', () => {
  it('a 204 is success: deleting an account says so, and leaves nothing behind', async () => {
    answer(204);
    useGame.setState({
      client: new HttpApiClient(''),
      authed: true,
      tier: 'lantern',
      mood: 'calm',
    });
    expect(await useGame.getState().deleteAccount('me@example.com')).toBe(true);
    const s = useGame.getState();
    expect([s.authed, s.tier, s.mood, s.error]).toEqual([false, 'free', null, null]);
  });

  it('a refusal carries the line the API said, and the player reads that line', async () => {
    const line = "your shelf holds 3 — the Keeper's Lantern widens it ✦";
    answer(403, { error: line });
    const client = new HttpApiClient('');
    await expect(client.createCreature('Pip')).rejects.toBeInstanceOf(ApiError);
    useGame.setState({ client, error: null });
    await useGame.getState().start('Pip');
    expect(useGame.getState().error).toBe(line);
  });

  it('a bare refusal still gets a hint, never a raw code', async () => {
    answer(403, { error: 'invalid CSRF token' });
    useGame.setState({ client: new HttpApiClient(''), error: null });
    await useGame.getState().start('Pip');
    expect(useGame.getState().error).toMatch(/reload/);
  });
});
