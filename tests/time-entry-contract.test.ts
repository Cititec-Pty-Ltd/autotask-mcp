// Time entries carry their contract and billing fields in the compact result, and can be filtered
// by contract (contractId, noContract, contractType), so "unapproved time on T&M contracts or no
// contract" no longer needs one lookup per entry.

jest.mock('autotask-node', () => ({
  AutotaskClient: {
    create: jest.fn().mockRejectedValue(new Error('Mock: Cannot connect to Autotask API'))
  }
}));

import { AutotaskService, TIME_ENTRY_CONTRACT_TYPE_MAX } from '../src/services/autotask.service';
import { formatCompactResponse } from '../src/utils/response.formatter';
import { Logger } from '../src/utils/logger';
import type { McpServerConfig } from '../src/types/mcp';

const logger = new Logger('error');
const config: McpServerConfig = {
  name: 'test-server',
  version: '1.0.0',
  autotask: {
    username: 'test-username',
    secret: 'test-secret',
    integrationCode: 'test-integration-code',
    apiUrl: 'https://example.autotask.net/atservicesrest/',
  },
};

function jsonResponse(body: any, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
    json: async () => body,
  } as unknown as Response;
}

/** A fake Autotask that records each query and answers Contracts with `contracts` ids. */
function fake(contracts: number[]) {
  const queries: { entity: string; filter: any[] }[] = [];
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : (input as URL).toString();
    const [, prefix, entity, cursor] = url.match(/^(.*\/)(\w+)\/query(?:\?cursor=(\d+))?$/) || [];
    const body = JSON.parse(init!.body as string);
    if (!cursor) queries.push({ entity, filter: body.filter });
    if (entity !== 'Contracts') {
      return jsonResponse({ items: [{ id: 1, contractID: 55, billingCodeID: 29682801 }], pageDetails: { nextPageUrl: null } });
    }
    // Contracts page like Autotask: at most 500 a page, then nextPageUrl.
    const start = cursor ? Number(cursor) : 0;
    const items = contracts.slice(start, start + Math.min(body.MaxRecords, 500)).map(id => ({ id }));
    const next = start + items.length;
    return jsonResponse({
      items,
      pageDetails: { nextPageUrl: next < contracts.length ? `${prefix}Contracts/query?cursor=${next}` : null },
    });
  });
  return queries;
}

describe('autotask_search_time_entries: contract filters and fields', () => {
  afterEach(() => jest.restoreAllMocks());

  test('contractId filters on contractID', async () => {
    const q = fake([]);
    await new AutotaskService(config, logger).searchTimeEntries({ contractId: 55 } as any);
    expect(q).toHaveLength(1);
    expect(q[0].entity).toBe('TimeEntries');
    expect(q[0].filter).toContainEqual({ op: 'eq', field: 'contractID', value: 55 });
  });

  test('noContract keeps only entries without a contract', async () => {
    const q = fake([]);
    await new AutotaskService(config, logger).searchTimeEntries({ noContract: true, approvalStatus: 'unapproved' } as any);
    expect(q[0].filter).toContainEqual({ op: 'notExist', field: 'contractID' });
    expect(q[0].filter).toContainEqual({ op: 'notExist', field: 'billingApprovalDateTime' });
  });

  test('noContract with contractId or contractType is refused before any request', async () => {
    const q = fake([1]);
    const s = new AutotaskService(config, logger);
    await expect(s.searchTimeEntries({ noContract: true, contractId: 5 } as any)).rejects.toThrow(/cannot be combined/);
    await expect(s.searchTimeEntries({ noContract: true, contractType: 1 } as any)).rejects.toThrow(/cannot be combined/);
    expect(q).toEqual([]);
  });

  test('contractType looks up that type\'s contracts, then filters time entries on their IDs', async () => {
    const q = fake([11, 12, 13]);
    const r = await new AutotaskService(config, logger).searchTimeEntries({ contractType: 1, dateWorkedAfter: '2026-10-01' } as any);
    expect(q.map(x => x.entity)).toEqual(['Contracts', 'TimeEntries']);
    expect(q[0].filter).toEqual([{ op: 'eq', field: 'contractType', value: 1 }]);
    expect(q[1].filter).toContainEqual({ op: 'in', field: 'contractID', value: [11, 12, 13] });
    expect(q[1].filter).toContainEqual({ op: 'gte', field: 'dateWorked', value: '2026-10-01' });
    expect(r).toHaveLength(1);
  });

  test('contractType with no such contracts returns nothing, without querying time entries', async () => {
    const q = fake([]);
    expect(await new AutotaskService(config, logger).searchTimeEntries({ contractType: 9 } as any)).toEqual([]);
    expect(q.map(x => x.entity)).toEqual(['Contracts']);
  });

  test('contractType matching too many contracts is refused, with advice', async () => {
    const q = fake(Array.from({ length: TIME_ENTRY_CONTRACT_TYPE_MAX + 5 }, (_, i) => i + 1));
    await expect(new AutotaskService(config, logger).searchTimeEntries({ contractType: 7 } as any))
      .rejects.toThrow(/More than 500 contracts/);
    expect(q.map(x => x.entity)).toEqual(['Contracts']);
  });

  test('the compact result keeps the contract, work type and billing fields', () => {
    const entry = {
      id: 9, resourceID: 2, ticketID: 3, dateWorked: '2026-10-02', hoursWorked: 1.5, hoursToBill: 1.5,
      isNonBillable: false, contractID: 55, billingCodeID: 29682801, billingApprovalDateTime: null,
      summaryNotes: 'Fixed it', internalNotes: '', createDate: '2026-10-02', impersonatorCreatorResourceID: 4,
    };
    const item = formatCompactResponse([entry], 'timeEntries', {}).items[0];
    expect(item).toMatchObject({ contractID: 55, billingCodeID: 29682801, hoursToBill: 1.5, isNonBillable: false });
    expect(item).not.toHaveProperty('billingApprovalDateTime');   // null: still dropped, as before
    expect(item).not.toHaveProperty('impersonatorCreatorResourceID');
  });
});
