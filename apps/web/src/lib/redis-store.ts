import "server-only";
import Redis from "ioredis";

export interface KvStore<T> {
  get(key: string): Promise<T | undefined>;
  set(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  all(): Promise<Record<string, T>>;
}

let client: Redis | undefined;

function getClient(): Redis {
  if (!client) {
    const url = process.env.REDIS_URL;
    if (!url) throw new Error("REDIS_URL is not set");
    client = new Redis(url, { maxRetriesPerRequest: 2 });
  }
  return client;
}

function parse<T>(raw: string | null): T | undefined {
  return raw === null ? undefined : (JSON.parse(raw) as T);
}

export function createRedisStore<T>(name: string): KvStore<T> {
  const prefix = `soroshares:${name}:`;
  const key = (id: string) => `${prefix}${id}`;

  return {
    async get(id) {
      return parse<T>(await getClient().get(key(id)));
    },
    async set(id, value) {
      await getClient().set(key(id), JSON.stringify(value));
    },
    async delete(id) {
      await getClient().del(key(id));
    },
    async all() {
      const redis = getClient();
      const keys: string[] = [];
      let cursor = "0";
      do {
        const [next, batch] = await redis.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 200);
        cursor = next;
        keys.push(...batch);
      } while (cursor !== "0");
      if (keys.length === 0) return {};
      const values = await redis.mget(...keys);
      const result: Record<string, T> = {};
      keys.forEach((k, i) => {
        const value = parse<T>(values[i]);
        if (value !== undefined) result[k.slice(prefix.length)] = value;
      });
      return result;
    },
  };
}
