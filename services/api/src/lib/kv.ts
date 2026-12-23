import Redis from 'ioredis';

/**
 * The small slice of Redis that the API needs: short-lived login state and rate
 * limit counters. `MemoryKV` backs tests and single-process dev without Redis.
 */
export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
  /** Increments a counter, setting its expiry when it is first created. Returns the new value. */
  incr(key: string, ttlSeconds: number): Promise<number>;
  ttl(key: string): Promise<number>;
  close(): Promise<void>;
}

export class MemoryKV implements KeyValueStore {
  private store = new Map<string, { value: string; expiresAt: number }>();

  private live(key: string) {
    const e = this.store.get(key);
    if (!e) return null;
    if (e.expiresAt <= Date.now()) {
      this.store.delete(key);
      return null;
    }
    return e;
  }

  async get(key: string) {
    return this.live(key)?.value ?? null;
  }
  async set(key: string, value: string, ttlSeconds: number) {
    this.store.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  }
  async del(key: string) {
    this.store.delete(key);
  }
  async incr(key: string, ttlSeconds: number) {
    const e = this.live(key);
    const next = (e ? Number(e.value) : 0) + 1;
    this.store.set(key, { value: String(next), expiresAt: e ? e.expiresAt : Date.now() + ttlSeconds * 1000 });
    return next;
  }
  async ttl(key: string) {
    const e = this.live(key);
    return e ? Math.ceil((e.expiresAt - Date.now()) / 1000) : -2;
  }
  async close() {
    this.store.clear();
  }
}

export class RedisKV implements KeyValueStore {
  constructor(private readonly client: Redis) {}

  static fromUrl(url: string) {
    const client = new Redis(url, { maxRetriesPerRequest: 3, enableOfflineQueue: true, lazyConnect: false });
    client.on('error', (err) => {
      // Logged once per error; requests that need Redis fail with a clear 5xx instead of crashing the process.
      console.warn('[redis]', err.message);
    });
    return new RedisKV(client);
  }

  async get(key: string) {
    return this.client.get(key);
  }
  async set(key: string, value: string, ttlSeconds: number) {
    await this.client.set(key, value, 'EX', ttlSeconds);
  }
  async del(key: string) {
    await this.client.del(key);
  }
  async incr(key: string, ttlSeconds: number) {
    const results = await this.client.multi().incr(key).expire(key, ttlSeconds, 'NX').exec();
    return Number(results?.[0]?.[1] ?? 0);
  }
  async ttl(key: string) {
    return this.client.ttl(key);
  }
  async close() {
    await this.client.quit();
  }
}
