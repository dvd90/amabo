import type { AnthropicLike } from '@amabo/ai';
import { describe, expect, it, vi } from 'vitest';
import { InMemoryRepository } from '../repo/memory.js';
import { modelBudget } from './budget.js';
import { modelSoul } from './soul.js';
import { aiSymposiumNarrator } from './symposium-ai.js';
import type { SymposiumContext } from './symposium.js';

const newborn = { id: 'c1', name: 'Pip', seed: 7, ownerId: 'u1' };
const evening: SymposiumContext = {
  participants: [],
  outline: { connections: [], moments: [], outcomes: [], bonds: [], events: [] },
  ownerId: 'u1',
};

function setup(callsPerDay: number) {
  const repo = new InMemoryRepository();
  const create = vi.fn().mockResolvedValue({
    content: [
      {
        type: 'tool_use',
        name: 'record_symposium',
        input: { transcript: [{ speaker: 'Pip', text: 'To the dark made smaller.' }] },
      },
      {
        type: 'tool_use',
        name: 'condense_soul',
        input: {
          essence: 'a held breath',
          temperament: 'patient',
          loves: ['moss', 'rain'],
          fears: ['the lid'],
          quirk: 'counts the corners',
        },
      },
    ],
    usage: { input_tokens: 900, output_tokens: 120 },
  });
  const client = { messages: { create } } as unknown as AnthropicLike;
  const budget = modelBudget({ repo, clock: () => 1_000_000, callsPerDay, provider: 'test' });
  const local = { narrate: vi.fn().mockResolvedValue([{ speaker: '', text: 'a quiet glade' }]) };
  const spent = () => repo.countTelemetry('narration', { since: 0, userId: 'u1' });
  return { create, client, budget, local, spent };
}

describe('one purse for every model call (L3)', () => {
  it('a gathering and a birth both land in the ledger', async () => {
    const s = setup(10);
    await aiSymposiumNarrator(s.client, s.local, s.budget).narrate(evening);
    expect(await s.spent()).toBe(1);
    await modelSoul(s.client, s.budget)(newborn);
    expect(await s.spent()).toBe(2);
  });

  it('once the day is spent neither calls the model, and both still answer', async () => {
    const s = setup(0);
    const lines = await aiSymposiumNarrator(s.client, s.local, s.budget).narrate(evening);
    expect(lines[0]!.text).toBe('a quiet glade');
    expect((await modelSoul(s.client, s.budget)(newborn)).essence).toBeTruthy();
    expect(s.create).not.toHaveBeenCalled();
  });
});
