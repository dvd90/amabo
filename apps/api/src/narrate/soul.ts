/**
 * narrate/soul.ts — condense a newborn's Soulmark (STORY.md §8½). LLM-elaborated when a
 * provider is awake and the day's budget is open (a birth is a milestone); the seeded
 * local mark otherwise. Never an error: a birth always works.
 */

import { generatePersona, localPersona, type AnthropicLike } from '@amabo/ai';
import type { PersonaT } from '@amabo/shared';
import { noopLogger, type Logger } from '../logger.js';
import type { ModelBudget } from './budget.js';

export interface SoulInput {
  id: string;
  name: string;
  seed: number;
  ownerId: string | null;
}

export function modelSoul(
  client: AnthropicLike,
  budget: ModelBudget,
  logger: Logger = noopLogger,
): (input: SoulInput) => Promise<PersonaT> {
  return async (input) => {
    try {
      if (!(await budget.open())) return localPersona(input);
      const out = await generatePersona(input, client);
      if (out.source === 'model') await budget.record('persona', input.ownerId, out.usage);
      else {
        // The model was asked and could not answer. The birth still worked; ops should know.
        logger.warn('model soulmark failed — the seeded mark stands in', {
          creature: input.name,
          reason: out.reason ?? null,
        });
      }
      return out.persona;
    } catch (err) {
      logger.error('the soulmark failed — the seeded mark stands in', { err });
      return localPersona(input);
    }
  };
}
