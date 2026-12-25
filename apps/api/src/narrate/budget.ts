/**
 * narrate/budget.ts — the one purse every model call is paid from (LAUNCH_PLAN.md L3).
 * `open()` is the global daily breaker; `record()` writes the cost ledger row the breaker
 * counts. Any new model-backed voice takes one of these, so none can spend unseen.
 */

import type { Clock } from '../clock.js';
import type { Repository } from '../repo/types.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ModelBudget {
  /** False once the day's model calls are spent — use the local voice. */
  open(): Promise<boolean>;
  record(
    mode: string,
    userId: string | null,
    usage?: { inputTokens: number; outputTokens: number },
  ): Promise<void>;
}

export function modelBudget(deps: {
  repo: Repository;
  clock: Clock;
  callsPerDay: number;
  provider: string;
}): ModelBudget {
  const { repo, clock } = deps;
  return {
    async open() {
      const since = clock() - DAY_MS;
      return (await repo.countTelemetry('narration', { since })) < deps.callsPerDay;
    },
    async record(mode, userId, usage) {
      await repo.addTelemetry([
        {
          name: 'narration',
          anonId: null,
          userId,
          at: clock(),
          props: {
            mode,
            provider: deps.provider,
            inputTokens: usage?.inputTokens ?? null,
            outputTokens: usage?.outputTokens ?? null,
          },
        },
      ]);
    },
  };
}
