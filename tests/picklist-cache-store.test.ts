// Process-wide, tenant-keyed field info cache: gateway mode builds a new
// PicklistCache per request, so the cache must outlive the instance, expire
// after FIELD_INFO_TTL_MS, and never share entries between tenants.

import { PicklistCache, FieldInfo, FIELD_INFO_TTL_MS, _resetFieldInfoStore } from '../src/services/picklist.cache';

const logger = { info: jest.fn(), error: jest.fn(), debug: jest.fn(), warn: jest.fn() };

function fields(label: string): FieldInfo[] {
  return [{
    name: 'queueID', dataType: 'integer', isRequired: false, isReadOnly: false, isQueryable: true,
    isReference: false, isPickList: true, picklistValues: [{ value: '1', label, isActive: true }],
  }];
}

const flush = () => new Promise((r) => setImmediate(r));

let now = 1_000_000;
beforeEach(() => {
  _resetFieldInfoStore();
  now = 1_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => jest.restoreAllMocks());

describe('PicklistCache process-wide store', () => {
  it('is a 1-hour TTL', () => {
    expect(FIELD_INFO_TTL_MS).toBe(60 * 60_000);
  });

  it('a new instance for the same tenant reuses the cached load within the TTL', async () => {
    const fn = jest.fn(async () => fields('Tier 1'));
    await new PicklistCache(logger as any, fn, { tenantKey: 'api@tenant-a' }).getQueues();
    now += FIELD_INFO_TTL_MS - 1;
    // Next gateway request: a fresh instance, same tenant (case-insensitive).
    const queues = await new PicklistCache(logger as any, fn, { tenantKey: 'API@TENANT-A' }).getQueues();
    expect(queues[0]?.label).toBe('Tier 1');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('loads afresh once the TTL has passed', async () => {
    let loads = 0;
    const fn = jest.fn(async (): Promise<FieldInfo[]> => fields(`load ${++loads}`));
    await new PicklistCache(logger as any, fn, { tenantKey: 'api@tenant-a' }).getQueues();
    await flush();
    now += FIELD_INFO_TTL_MS + 1;
    const queues = await new PicklistCache(logger as any, fn, { tenantKey: 'api@tenant-a' }).getQueues();
    expect(fn).toHaveBeenCalledTimes(2);
    expect(queues[0]?.label).toBe('load 2');
  });

  it('never shares entries between tenants', async () => {
    const a = jest.fn(async () => fields('Tenant A queue'));
    const b = jest.fn(async () => fields('Tenant B queue'));
    const ca = new PicklistCache(logger as any, a, { tenantKey: 'api@tenant-a' });
    const cb = new PicklistCache(logger as any, b, { tenantKey: 'api@tenant-b' });
    expect((await ca.getQueues())[0]?.label).toBe('Tenant A queue');
    expect((await cb.getQueues())[0]?.label).toBe('Tenant B queue');
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);

    // Clearing one tenant leaves the other's entry alone.
    cb.clearCache();
    await ca.getQueues();
    expect(a).toHaveBeenCalledTimes(1);
    await cb.getQueues();
    expect(b).toHaveBeenCalledTimes(2);
  });

  it('without a tenant key nothing is shared between instances', async () => {
    const fn = jest.fn(async () => fields('x'));
    await new PicklistCache(logger as any, fn).getQueues();
    await new PicklistCache(logger as any, fn).getQueues();
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('shares one in-flight load between concurrent callers and instances', async () => {
    let resolve!: (f: FieldInfo[]) => void;
    const fn = jest.fn(() => new Promise<FieldInfo[]>((r) => { resolve = r; }));
    const p1 = new PicklistCache(logger as any, fn, { tenantKey: 'api@tenant-a' }).getQueues();
    const p2 = new PicklistCache(logger as any, fn, { tenantKey: 'api@tenant-a' }).getTicketStatuses();
    await flush();
    resolve(fields('Tier 1'));
    await Promise.all([p1, p2]);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('does not cache a failed load: the next call retries', async () => {
    const fn = jest.fn(async (): Promise<FieldInfo[]> => {
      if (fn.mock.calls.length === 1) throw new Error('HTTP 500');
      return fields('ok');
    });
    await expect(new PicklistCache(logger as any, fn, { tenantKey: 'api@tenant-a' }).getQueues()).rejects.toThrow('HTTP 500');
    await flush();
    const queues = await new PicklistCache(logger as any, fn, { tenantKey: 'api@tenant-a' }).getQueues();
    expect(queues[0]?.label).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('does not cache an empty field list', async () => {
    const fn = jest.fn(async (): Promise<FieldInfo[]> => (fn.mock.calls.length === 1 ? [] : fields('ok')));
    expect(await new PicklistCache(logger as any, fn, { tenantKey: 'api@tenant-a' }).getQueues()).toEqual([]);
    await flush();
    expect((await new PicklistCache(logger as any, fn, { tenantKey: 'api@tenant-a' }).getQueues())[0]?.label).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('a signalled load is cached for later unsignalled callers', async () => {
    const fn = jest.fn(async () => fields('Tier 1'));
    await new PicklistCache(logger as any, fn, { tenantKey: 'api@tenant-a' })
      .getFields('Tickets', { signal: new AbortController().signal });
    await new PicklistCache(logger as any, fn, { tenantKey: 'api@tenant-a' }).getQueues();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('the store key never holds the tenant key in clear', async () => {
    const fn = jest.fn(async () => fields('x'));
    const cache = new PicklistCache(logger as any, fn, { tenantKey: 'api@tenant-a' });
    await cache.getQueues();
    const keys = [...((cache as any).store as Map<string, unknown>).keys()];
    expect(keys).toHaveLength(1);
    expect(keys[0]).not.toContain('tenant-a');
    expect(keys[0]).toMatch(/^[0-9a-f]{64}\|Tickets$/);
  });
});
