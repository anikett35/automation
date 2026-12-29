// State storage: Redis when REDIS_URL is set (production), otherwise a JSON file (local runs),
// or memory (tests). Only the handful of commands the automation uses.

import fs from 'node:fs';
import path from 'node:path';
import Redis from 'ioredis';

export interface Store {
  get(key: string): Promise<string | null>;
  /** `nx`: only set when missing. `ttlMs`: expire after. Returns false when nx refused. */
  set(key: string, value: string, opts?: { nx?: boolean; ttlMs?: number }): Promise<boolean>;
  del(...keys: string[]): Promise<void>;
  rpush(key: string, ...values: string[]): Promise<void>;
  lrange(key: string): Promise<string[]>;
  /** Removes the first `count` items. */
  lshift(key: string, count: number): Promise<void>;
  sadd(key: string, value: string): Promise<void>;
  srem(key: string, value: string): Promise<void>;
  sismember(key: string, value: string): Promise<boolean>;
  smembers(key: string): Promise<string[]>;
  incr(key: string): Promise<number>;
  close(): Promise<void>;
}

type Entry = { v: string | string[]; t?: number; kind: 'str' | 'list' | 'set' };

/** In-memory store; `persist` is called after every write (file store). */
export class MemoryStore implements Store {
  protected data = new Map<string, Entry>();
  constructor(private readonly persist: (data: Map<string, Entry>) => void = () => {}) {}

  private live(key: string): Entry | undefined {
    const e = this.data.get(key);
    if (e?.t && e.t < Date.now()) { this.data.delete(key); return undefined; }
    return e;
  }
  private save() { this.persist(this.data); }

  async get(key: string) { const e = this.live(key); return e?.kind === 'str' ? (e.v as string) : null; }
  async set(key: string, value: string, opts: { nx?: boolean; ttlMs?: number } = {}) {
    if (opts.nx && this.live(key)) return false;
    this.data.set(key, { kind: 'str', v: value, ...(opts.ttlMs ? { t: Date.now() + opts.ttlMs } : {}) });
    this.save();
    return true;
  }
  async del(...keys: string[]) { keys.forEach((k) => this.data.delete(k)); this.save(); }
  async rpush(key: string, ...values: string[]) {
    const e = this.live(key);
    const list = e?.kind === 'list' ? (e.v as string[]) : [];
    this.data.set(key, { kind: 'list', v: [...list, ...values] });
    this.save();
  }
  async lrange(key: string) { const e = this.live(key); return e?.kind === 'list' ? [...(e.v as string[])] : []; }
  async lshift(key: string, count: number) {
    const e = this.live(key);
    if (e?.kind !== 'list') return;
    const rest = (e.v as string[]).slice(count);
    if (rest.length) this.data.set(key, { kind: 'list', v: rest }); else this.data.delete(key);
    this.save();
  }
  async sadd(key: string, value: string) {
    const e = this.live(key);
    const set = new Set(e?.kind === 'set' ? (e.v as string[]) : []);
    set.add(value);
    this.data.set(key, { kind: 'set', v: [...set] });
    this.save();
  }
  async srem(key: string, value: string) {
    const e = this.live(key);
    if (e?.kind !== 'set') return;
    this.data.set(key, { kind: 'set', v: (e.v as string[]).filter((x) => x !== value) });
    this.save();
  }
  async sismember(key: string, value: string) { const e = this.live(key); return e?.kind === 'set' && (e.v as string[]).includes(value); }
  async smembers(key: string) { const e = this.live(key); return e?.kind === 'set' ? [...(e.v as string[])] : []; }
  async incr(key: string) {
    const n = Number((await this.get(key)) ?? 0) + 1;
    const e = this.live(key);
    this.data.set(key, { kind: 'str', v: String(n), ...(e?.t ? { t: e.t } : {}) });
    this.save();
    return n;
  }
  async close() {}
}

/** Memory store saved to a JSON file after each write. Fine for one local process. */
export class FileStore extends MemoryStore {
  constructor(file: string) {
    super((data) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(Object.fromEntries(data)));
    });
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Entry>;
      for (const [k, v] of Object.entries(raw)) this.data.set(k, v);
    }
  }
}

export class RedisStore implements Store {
  private readonly r: Redis;
  constructor(url: string, private readonly prefix = 'carlist:') {
    this.r = new Redis(url, { maxRetriesPerRequest: 3 });
  }
  private k(key: string) { return this.prefix + key; }
  async get(key: string) { return this.r.get(this.k(key)); }
  async set(key: string, value: string, opts: { nx?: boolean; ttlMs?: number } = {}) {
    const args: Array<string | number> = [];
    if (opts.ttlMs) args.push('PX', opts.ttlMs);
    if (opts.nx) args.push('NX');
    const res = await (this.r.set as (...a: unknown[]) => Promise<string | null>)(this.k(key), value, ...args);
    return res === 'OK';
  }
  async del(...keys: string[]) { if (keys.length) await this.r.del(...keys.map((k) => this.k(k))); }
  async rpush(key: string, ...values: string[]) { if (values.length) await this.r.rpush(this.k(key), ...values); }
  async lrange(key: string) { return this.r.lrange(this.k(key), 0, -1); }
  async lshift(key: string, count: number) { await this.r.ltrim(this.k(key), count, -1); }
  async sadd(key: string, value: string) { await this.r.sadd(this.k(key), value); }
  async srem(key: string, value: string) { await this.r.srem(this.k(key), value); }
  async sismember(key: string, value: string) { return (await this.r.sismember(this.k(key), value)) === 1; }
  async smembers(key: string) { return this.r.smembers(this.k(key)); }
  async incr(key: string) { return this.r.incr(this.k(key)); }
  async close() { await this.r.quit(); }
}

export function openStore(redisUrl: string, stateFile: string): Store {
  return redisUrl ? new RedisStore(redisUrl) : new FileStore(stateFile);
}

export const keys = {
  session: 'dealersip:session',
  /** Photo link id -> Wapkit message id (see media-store.ts). */
  media: (id: string) => `media:${id}`,
  /** Message ids of a sender's current batch. */
  batch: (bot: string, from: string) => `batch:${bot}:${from}`,
  /** Snapshot of one message from the webhook (type, content). */
  message: (id: string) => `msg:${id}`,
  last: (bot: string, from: string) => `last:${bot}:${from}`,
  pending: (bot: string, from: string) => `pending:${bot}:${from}`,
  lock: (bot: string, from: string) => `lock:${bot}:${from}`,
  /** Menu choice of a sender: "menu" (asked Sell / Buy), "sell" (car posting on). Cleared when a car is posted. */
  mode: (bot: string, from: string) => `mode:${bot}:${from}`,
  /** "done" came before the photos: the one wait for them has been used. */
  late: (bot: string, from: string) => `late:${bot}:${from}`,
  /** Last state set for Wapkit's AI in this chat: "on" or "off". Short-lived, so a tag changed by hand is corrected. */
  ai: (bot: string, from: string) => `ai:${bot}:${from}`,
  /** Senders whose chat has the Wapkit AI switched on (Buy): "bot|from|leadId". */
  aiOn: 'ai-on',
  /** Senders with an open batch or a car waiting for details: "bot|from|leadId". */
  active: 'active',
  /** Senders whose batch waits for a Dealersip login. */
  waiting: 'waiting',
  vins: 'vins',
  /** "Received" reply already sent for the current car. */
  acked: (bot: string, from: string) => `acked:${bot}:${from}`,
  /** Cached RC lookup (car fields only, no owner data). */
  rc: (rc: string) => `rc:${rc}`,
  stock: (day: string) => `stock:${day}`,
};
