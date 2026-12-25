import { redis } from '@remppeg/infra';

const TTL = 20_000;
const RELEASE = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`;

/**
 * Lets only one replica render a given hash. Losing the race returns null: the caller retries
 * later and finds the winner's result in the cache. The owner is a job id, so when a replica
 * dies, whoever recovers its job takes the abandoned lock over instead of waiting it out.
 */
export async function acquireLock(inputHash: string, owner: string) {
  const key = `remppeg:lock:${inputHash}`;
  const acquired = await redis.set(key, owner, 'PX', TTL, 'NX');
  if (acquired !== 'OK' && (await redis.get(key)) !== owner) return null;
  await redis.pexpire(key, TTL);
  const timer = setInterval(() => void redis.pexpire(key, TTL).catch(() => {}), TTL / 3);
  return {
    async release() {
      clearInterval(timer);
      await redis.eval(RELEASE, 1, key, owner);
    },
  };
}
