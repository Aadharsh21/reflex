/**
 * Streaming summaries that use fixed memory however much data passes through:
 * HyperLogLog for distinct counts, Space-Saving for the most frequent values, Welford for
 * mean and variance, and reservoir sampling for quantiles. Each is exact while the data is
 * small and switches to its estimate only when it has to.
 */
/** MurmurHash3 x86 32-bit over the UTF-16 code units of a string. */
export declare function murmur3(text: string, seed?: number): number;
/**
 * HyperLogLog (Flajolet et al. 2007) with linear counting for small ranges. With p = 14 the
 * standard error is about 0.8% and it uses 16 KB. Two 32-bit hashes give the register index
 * and a 32-bit rank, so there is no large-range correction to make.
 */
export declare class HyperLogLog {
    private readonly p;
    private readonly m;
    private readonly registers;
    constructor(p?: number);
    add(value: string): void;
    estimate(): number;
}
/** Distinct count: exact up to `exactLimit` values, HyperLogLog after that. */
export declare class DistinctCounter {
    private exact;
    private readonly hll;
    private readonly exactLimit;
    constructor(exactLimit?: number);
    add(value: string): void;
    get isExact(): boolean;
    count(): number;
}
/**
 * Most frequent values. Exact counting while there are few distinct values; past `exactLimit`
 * it becomes Space-Saving (Metwally, Agrawal and El Abbadi 2005) with `k` counters, whose
 * counts overestimate by at most `error`.
 */
export declare class TopValues {
    private counts;
    private errors;
    private exact;
    private readonly k;
    private readonly exactLimit;
    constructor(k?: number, exactLimit?: number);
    add(value: string): void;
    /** Keep the top `k` counts when switching from exact counting to Space-Saving. */
    private shrink;
    get isExact(): boolean;
    top(n: number): {
        value: string;
        count: number;
        error: number;
    }[];
}
/** Running count, mean, variance, min and max (Welford 1962), numerically stable. */
export declare class RunningStats {
    count: number;
    mean: number;
    private m2;
    min: number;
    max: number;
    sum: number;
    add(x: number): void;
    /** Sample standard deviation. */
    stddev(): number;
}
/**
 * Uniform sample of a stream (Vitter's Algorithm R) with a fixed seed, so the same input gives
 * the same quantiles. Exact quantiles while the stream fits in the reservoir.
 */
export declare class Reservoir {
    readonly items: number[];
    private n;
    private readonly rand;
    private readonly size;
    constructor(size?: number, seed?: number);
    add(x: number): void;
    get isExact(): boolean;
    /** Quantiles by linear interpolation between closest ranks. */
    quantiles(qs: number[]): number[];
}
