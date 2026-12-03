/**
 * Streaming summaries that use fixed memory however much data passes through:
 * HyperLogLog for distinct counts, Space-Saving for the most frequent values, Welford for
 * mean and variance, and reservoir sampling for quantiles. Each is exact while the data is
 * small and switches to its estimate only when it has to.
 */

import { seededRandom } from './text.ts';

/** MurmurHash3 x86 32-bit over the UTF-16 code units of a string. */
export function murmur3(text: string, seed = 0): number {
  let h = seed >>> 0;
  const len = text.length;
  let i = 0;
  const c1 = 0xcc9e2d51;
  const c2 = 0x1b873593;
  while (i + 1 < len) {
    let k = (text.charCodeAt(i) & 0xffff) | ((text.charCodeAt(i + 1) & 0xffff) << 16);
    i += 2;
    k = Math.imul(k, c1);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, c2);
    h ^= k;
    h = (h << 13) | (h >>> 19);
    h = (Math.imul(h, 5) + 0xe6546b64) | 0;
  }
  if (i < len) {
    let k = text.charCodeAt(i) & 0xffff;
    k = Math.imul(k, c1);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, c2);
    h ^= k;
  }
  h ^= len;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * HyperLogLog (Flajolet et al. 2007) with linear counting for small ranges. With p = 14 the
 * standard error is about 0.8% and it uses 16 KB. Two 32-bit hashes give the register index
 * and a 32-bit rank, so there is no large-range correction to make.
 */
export class HyperLogLog {
  private readonly p: number;
  private readonly m: number;
  private readonly registers: Uint8Array;

  constructor(p = 14) {
    this.p = p;
    this.m = 1 << p;
    this.registers = new Uint8Array(this.m);
  }

  add(value: string): void {
    const idx = murmur3(value, 0x5bd1e995) >>> (32 - this.p);
    const w = murmur3(value, 0x1b873593);
    const rank = w === 0 ? 33 : Math.clz32(w) + 1;
    if (rank > this.registers[idx]!) this.registers[idx] = rank;
  }

  estimate(): number {
    let sum = 0;
    let zeros = 0;
    for (let i = 0; i < this.m; i++) {
      sum += 2 ** -this.registers[i]!;
      if (this.registers[i] === 0) zeros++;
    }
    const alpha = 0.7213 / (1 + 1.079 / this.m);
    const raw = (alpha * this.m * this.m) / sum;
    if (raw <= 2.5 * this.m && zeros > 0) return Math.round(this.m * Math.log(this.m / zeros));
    return Math.round(raw);
  }
}

/** Distinct count: exact up to `exactLimit` values, HyperLogLog after that. */
export class DistinctCounter {
  private exact: Set<string> | null = new Set();
  private readonly hll = new HyperLogLog();
  private readonly exactLimit: number;
  constructor(exactLimit = 50_000) {
    this.exactLimit = exactLimit;
  }

  add(value: string): void {
    this.hll.add(value);
    if (this.exact) {
      this.exact.add(value);
      if (this.exact.size > this.exactLimit) this.exact = null;
    }
  }

  get isExact(): boolean {
    return this.exact !== null;
  }

  count(): number {
    return this.exact ? this.exact.size : this.hll.estimate();
  }
}

/**
 * Most frequent values. Exact counting while there are few distinct values; past `exactLimit`
 * it becomes Space-Saving (Metwally, Agrawal and El Abbadi 2005) with `k` counters, whose
 * counts overestimate by at most `error`.
 */
export class TopValues {
  private counts = new Map<string, number>();
  private errors = new Map<string, number>();
  private exact = true;
  private readonly k: number;
  private readonly exactLimit: number;

  constructor(k = 64, exactLimit = 10_000) {
    this.k = k;
    this.exactLimit = exactLimit;
  }

  add(value: string): void {
    const c = this.counts.get(value);
    if (c !== undefined) {
      this.counts.set(value, c + 1);
      return;
    }
    if (this.exact && this.counts.size < this.exactLimit) {
      this.counts.set(value, 1);
      return;
    }
    if (this.exact) this.shrink();
    // Replace the smallest counter; its count becomes the newcomer's error bound.
    let minKey = '';
    let min = Number.POSITIVE_INFINITY;
    for (const [k, v] of this.counts) {
      if (v < min) {
        min = v;
        minKey = k;
      }
    }
    this.counts.delete(minKey);
    this.errors.delete(minKey);
    this.counts.set(value, min + 1);
    this.errors.set(value, min);
  }

  /** Keep the top `k` counts when switching from exact counting to Space-Saving. */
  private shrink(): void {
    this.exact = false;
    const top = [...this.counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, this.k);
    const floor = top.length ? top[top.length - 1]![1] : 0;
    this.counts = new Map(top);
    // Anything dropped had at most `floor` occurrences; that bounds every count from now on.
    this.errors = new Map(top.map(([k]) => [k, floor]));
  }

  get isExact(): boolean {
    return this.exact;
  }

  top(n: number): { value: string; count: number; error: number }[] {
    return [...this.counts.entries()]
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      .slice(0, n)
      .map(([value, count]) => ({ value, count, error: this.errors.get(value) ?? 0 }));
  }
}

/** Running count, mean, variance, min and max (Welford 1962), numerically stable. */
export class RunningStats {
  count = 0;
  mean = 0;
  private m2 = 0;
  min = Number.POSITIVE_INFINITY;
  max = Number.NEGATIVE_INFINITY;
  sum = 0;

  add(x: number): void {
    this.count++;
    const d = x - this.mean;
    this.mean += d / this.count;
    this.m2 += d * (x - this.mean);
    if (x < this.min) this.min = x;
    if (x > this.max) this.max = x;
    this.sum += x;
  }

  /** Sample standard deviation. */
  stddev(): number {
    return this.count > 1 ? Math.sqrt(this.m2 / (this.count - 1)) : 0;
  }
}

/**
 * Uniform sample of a stream (Vitter's Algorithm R) with a fixed seed, so the same input gives
 * the same quantiles. Exact quantiles while the stream fits in the reservoir.
 */
export class Reservoir {
  readonly items: number[] = [];
  private n = 0;
  private readonly rand: () => number;
  private readonly size: number;

  constructor(size = 10_000, seed = 42) {
    this.size = size;
    this.rand = seededRandom(seed);
  }

  add(x: number): void {
    this.n++;
    if (this.items.length < this.size) {
      this.items.push(x);
      return;
    }
    const j = Math.floor(this.rand() * this.n);
    if (j < this.size) this.items[j] = x;
  }

  get isExact(): boolean {
    return this.n <= this.size;
  }

  /** Quantiles by linear interpolation between closest ranks. */
  quantiles(qs: number[]): number[] {
    const s = [...this.items].sort((a, b) => a - b);
    if (s.length === 0) return qs.map(() => Number.NaN);
    return qs.map((q) => {
      const pos = (s.length - 1) * q;
      const lo = Math.floor(pos);
      const hi = Math.ceil(pos);
      return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
    });
  }
}
