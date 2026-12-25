/**
 * service/serial.ts — one Light, one hand at a time. Care is read-modify-write, so two
 * taps landing together could split one overflow into two children or lose an act of
 * care. Work sharing a key runs in order; unrelated keys never wait on each other. Work
 * that touches two Lights takes both keys, always in sorted order, so it cannot deadlock.
 *
 * ponytail: in-process, like rateLimit.ts. A second API instance needs a Postgres
 * advisory lock here instead.
 */

const tails = new Map<string, Promise<unknown>>();

function withKey<T>(key: string, work: () => Promise<T>): Promise<T> {
  const run = (tails.get(key) ?? Promise.resolve()).then(work);
  const tail = run.catch(() => {});
  tails.set(key, tail);
  void tail.then(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  return run;
}

export function serialize<T>(
  keys: string | null | (string | null)[],
  work: () => Promise<T>,
): Promise<T> {
  const sorted = [...new Set([keys].flat().map((k) => k ?? 'anon'))].sort();
  return sorted.reduceRight<() => Promise<T>>((next, key) => () => withKey(key, next), work)();
}
