import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import RedisMock from 'ioredis-mock';
import { getRedisClient, getReportCache, claimDehydrated, setDehydrated, setHydrated, isHydratedFresh, buildRequestCacheKey, scopeCacheKeyToOwner, closeRedis } from '../../src/cache/redisCache.js';
import { buildCommitReportCacheKey } from '../../src/presets/commit-report/cacheKey.js';

vi.mock('ioredis', () => ({ default: class extends RedisMock {
    constructor(...args: ConstructorParameters<typeof RedisMock>) {
        super(...args);
        Object.defineProperty(this, 'status', { configurable: true, value: 'connecting' });
        this.on('ready', () => Object.defineProperty(this, 'status', { configurable: true, value: 'ready' }));
    }
} }));

describe('Cache', () => {
    beforeEach(async () => {
        await closeRedis();
    });

    afterEach(async () => {
        await closeRedis();
    });

    it('should build generic cache key deterministically', () => {
        const key = buildRequestCacheKey({
            tenantId: 'tenant-1',
            requestId: 'req-1',
            prompt: 'Hello',
            payload: { a: 1, b: 'x' },
            responseMode: 'json',
        });
        const key2 = buildRequestCacheKey({
            tenantId: 'tenant-1',
            requestId: 'req-1',
            prompt: 'Hello',
            payload: { b: 'x', a: 1 },
            responseMode: 'json',
        });

        expect(key).toContain('tenant-1');
        expect(key).toContain('req-1');
        expect(key).toBe(key2);
    });

    it('isolates caller-provided cache keys by authenticated owner', () => {
        const request = { prompt: 'Hello', cacheKey: 'shared-key' };

        const ownerA = buildRequestCacheKey(request, 'owner-a');
        const ownerB = buildRequestCacheKey(request, 'owner-b');

        expect(ownerA).not.toBe(ownerB);
        expect(ownerA).not.toContain('owner-a');
        expect(ownerB).not.toContain('owner-b');
    });

    it('scopes compatibility keys per owner without leaking key material', () => {
        const scopedA = scopeCacheKeyToOwner('stepper:report:user-1:abc', 'owner-a');
        const scopedB = scopeCacheKeyToOwner('stepper:report:user-1:abc', 'owner-b');

        expect(scopedA).not.toBe(scopedB);
        expect(scopedA).not.toContain('owner-a');
        expect(scopedA).not.toContain('user-1');
        expect(scopeCacheKeyToOwner('stepper:report:user-1:abc')).toBe('stepper:report:user-1:abc');
    });

    it('should build commit compatibility cache key correctly', () => {
        const key = buildCommitReportCacheKey({
            userId: 'user123',
            commitSha: 'abc123',
            repo: 'org/repo',
            message: 'feat: test',
            files: ['a.ts'],
            components: ['api'],
            diffSummary: '+ test',
            template: 'default',
        });
        expect(key).toContain('user123');
        expect(key).toContain('abc123');
    });

    it('should return null for non-existent cache entry', async () => {
        const result = await getReportCache('non-existent-key');
        expect(result).toBeNull();
    });

    it('keeps cache writes best-effort but fails closed on deduplication during reconnect', async () => {
        await getReportCache('warmup');
        const redis = getRedisClient();
        Object.defineProperty(redis, 'status', { configurable: true, value: 'reconnecting' });
        vi.useFakeTimers();
        try {
            const write = setHydrated('completed', { title: 'done' }, []);
            const claim = expect(claimDehydrated('new-job', 'job')).rejects.toThrow('timed out');
            await vi.advanceTimersByTimeAsync(3001);
            await expect(write).resolves.toBeUndefined();
            await claim;

            // A failed wait must not poison the next connection attempt.
            const read = getReportCache('warmup');
            Object.defineProperty(redis, 'status', { configurable: true, value: 'ready' });
            redis.emit('ready');
            await expect(read).resolves.toBeNull();
            expect(redis.listenerCount('ready')).toBe(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('should store and retrieve dehydrated cache entry', async () => {
        const key = 'test:dehydrated';
        const jobId = 'job-123';

        await setDehydrated(key, jobId);
        const result = await getReportCache(key);

        expect(result).toBeDefined();
        expect(result?.status).toBe('dehydrated');
        expect(result?.jobId).toBe(jobId);
    });

    it('should store and retrieve hydrated cache entry', async () => {
        const key = 'test:hydrated';
        const report = {
            title: 'Test Report',
            summary: 'Test summary',
            changes: ['Change 1'],
            rationale: 'Test rationale',
            impact_and_tests: 'Test impact',
            next_steps: ['Step 1'],
            tags: 'test',
        };

        await setHydrated(
            key,
            report,
            [],
            false,
            3600,
            { usedProvider: 'gemini', timings: { totalMs: 912, providerMs: 800 } },
        );
        const result = await getReportCache(key);

        expect(result).toBeDefined();
        expect(result?.status).toBe('hydrated');
        expect(result?.result).toEqual(report);
        expect(result?.usedProvider).toBe('gemini');
        expect(result?.timings).toEqual({ totalMs: 912, providerMs: 800 });
    });

    it('should identify fresh cache entries', () => {
        const freshEntry = {
            status: 'hydrated' as const,
            result: {},
            timestamps: {
                created: new Date().toISOString(),
                updated: new Date().toISOString(),
            },
        };

        expect(isHydratedFresh(freshEntry)).toBe(true);
    });

    it('should identify stale cache entries', () => {
        const staleEntry = {
            status: 'hydrated' as const,
            result: {},
            timestamps: {
                created: new Date(Date.now() - 86400 * 2 * 1000).toISOString(), // 2 days ago
                updated: new Date(Date.now() - 86400 * 2 * 1000).toISOString(),
            },
        };

        expect(isHydratedFresh(staleEntry)).toBe(false);
    });
});
