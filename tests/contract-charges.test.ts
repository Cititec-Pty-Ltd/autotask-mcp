// Contract charges: what the check refuses, what is copied from the last charge, what each write
// sends, and a list that stops part way. fetch is mocked by route.

import { AutotaskService } from '../src/services/autotask.service';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { TOOL_DEFINITIONS, TOOL_CATEGORIES } from '../src/handlers/tool.definitions';
import { CONTRACT_CHARGE_TOOLS } from '../src/handlers/contract-charges.tools';
import { Logger } from '../src/utils/logger';
import type { McpServerConfig } from '../src/types/mcp';
import { _resetZoneUrlCache } from '../src/utils/config';

const logger = new Logger('error');
const config: McpServerConfig = {
  name: 'test-server',
  version: '0.0.0',
  autotask: { username: 'user@example.com', secret: 'secret', integrationCode: 'integration-code', apiUrl: 'https://webservices2.autotask.net/ATServicesRest/' },
};

type Call = { method: string; path: string; body: any };
type Answer = unknown | ((call: Call) => unknown);
class Status { constructor(readonly status: number) {} }
let calls: Call[];

function mockRoutes(routes: Record<string, Answer>): void {
  calls = [];
  jest.spyOn(global, 'fetch' as any).mockImplementation((async (url: string, init: RequestInit) => {
    const path = decodeURIComponent(new URL(url).pathname).replace('/ATServicesRest/v1.0', '');
    const call = { method: String(init.method), path, body: init.body ? JSON.parse(init.body as string) : undefined };
    calls.push(call);
    const route = routes[`${call.method} ${path}`];
    const answer = route === undefined ? { items: [], pageDetails: {} } : typeof route === 'function' ? route(call) : route;
    const status = answer instanceof Status ? answer.status : 200;
    return { ok: status < 400, status, statusText: 'x', headers: { get: () => null }, text: async () => JSON.stringify(answer instanceof Status ? { errors: ['refused'] } : answer) };
  }) as any);
}
const writes = () => calls.filter(c => !/\/query$/.test(c.path) && c.method !== 'GET');

async function run(name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string; data: any; message: string }> {
  const result = await new AutotaskToolHandler(new AutotaskService(config, logger), logger).callTool(name, args) as any;
  const text = result.content[0].text as string;
  let parsed: any = {};
  try { parsed = JSON.parse(text); } catch { /* plain text error */ }
  return { isError: result.isError === true, text, data: parsed.data, message: parsed.message ?? text };
}

const items = (...rows: unknown[]) => ({ items: rows, pageDetails: {} });
const LAST = {
  id: 100, contractID: 10, name: 'Call Charges', description: 'Calls', datePurchased: '2026-11-30T00:00:00.000Z', unitPrice: 3.39, unitCost: 3.39,
  unitQuantity: 1, billingCodeID: 40, productID: 50, chargeType: 1, isBillableToCompany: true, isBilled: true, status: 3,
};
const base: Record<string, Answer> = {
  'POST /Contracts/query': items(
    { id: 10, contractName: 'Phones', companyID: 1, status: 1, startDate: '2020-01-01T00:00:00Z', endDate: '2030-12-31T00:00:00Z' },
    { id: 11, contractName: 'Phones B', companyID: 2, status: 1 }),
  'POST /Companies/query': items({ id: 1, companyName: 'Example One' }, { id: 2, companyName: 'Example Two' }),
  'POST /ContractCharges/query': items(LAST),
  'POST /BillingCodes/query': items({ id: 40, name: 'Goods', isActive: true }, { id: 41, name: 'Parts', isActive: true }, { id: 42, name: 'Old', isActive: false }),
};
const DEC = { companyName: 'example one', contractID: 10, name: 'call charges', datePurchased: '2026-12-31', unitPrice: 5.1 };
const TWO = { companyName: 'Example Two', contractID: 11, name: 'Setup', datePurchased: '2026-12-31', unitPrice: 10, unitCost: 4, unitQuantity: 2, billingCodeID: 41 };
const check = async (args: Record<string, unknown>) => (await run('autotask_check_contract_charges', args)).data;

beforeEach(() => _resetZoneUrlCache());
afterEach(() => jest.restoreAllMocks());

it('lists each tool once, in its category, with the right read-only mark', () => {
  for (const t of CONTRACT_CHARGE_TOOLS) {
    expect(TOOL_DEFINITIONS.filter(d => d.name === t.name)).toHaveLength(1);
    expect(TOOL_CATEGORIES.financial.tools).toContain(t.name);
    expect(t.annotations?.readOnlyHint).toBe(/_check_|_list_/.test(t.name));
  }
});

describe('adding charges', () => {
  it('copies the rest from the last charge of that name, the cost following the price', async () => {
    mockRoutes({ ...base, 'POST /Contracts/10/Charges': { itemId: 200 } });
    const r = await run('autotask_create_contract_charges', { charges: [DEC], totalAmount: 5.1 });
    expect(r.data).toMatchObject({ complete: true, added: [{ id: 200 }] });
    expect(writes()).toEqual([{ method: 'POST', path: '/Contracts/10/Charges', body: {
      contractID: 10, chargeType: 1, unitQuantity: 1, isBillableToCompany: true, description: 'Calls', billingCodeID: 40, productID: 50,
      unitCost: 5.1, name: 'call charges', datePurchased: '2026-12-31T00:00:00Z', unitPrice: 5.1,
    } }]);
  });

  it('checks several without sending and shows who is charged what', async () => {
    mockRoutes(base);
    const d = await check({ charges: [DEC, TWO], totalAmount: 25.1 });
    expect(d).toMatchObject({ canProceed: true, totalAmount: 25.1 });
    expect(d.summary[1]).toBe('Example Two: Setup 31/12/2026, 2 x $10.00 (Phones B)');
    expect(writes()).toEqual([]);
  });

  it('refuses a second charge of that name in the month unless it was asked for', async () => {
    mockRoutes(base);
    const nov = { ...DEC, datePurchased: '2026-11-05' };
    expect((await check({ charges: [nov], totalAmount: 5.1 })).problems[0]).toContain('already has "Call Charges" in that month (charge 100, 30/11/2026, $3.39)');
    const allowed = await check({ charges: [{ ...nov, allowDuplicate: true }], totalAmount: 5.1 });
    expect(allowed).toMatchObject({ canProceed: true });
    expect(allowed.warnings[0]).toContain('added as well');
    expect((await check({ charges: [DEC, DEC], totalAmount: 10.2 })).problems[0]).toContain('listed twice');
  });

  it('refuses the wrong client, a wrong total, a missing material code and bad fields, and sends nothing', async () => {
    mockRoutes(base);
    const bad: Array<[Record<string, unknown>, number, string]> = [
      [{ ...DEC, companyName: 'Example Two' }, 5.1, 'belongs to "Example One"'],
      [DEC, 51, 'add up to $5.10'],
      [{ ...TWO, billingCodeID: undefined }, 20, 'give billingCodeID'],
      [{ ...TWO, billingCodeID: 42 }, 20, 'not active'],
      [{ ...DEC, contractID: 99 }, 5.1, 'was not found'],
      [{ ...DEC, datePurchased: '2026-02-30' }, 5.1, 'real date'],
      [{ ...DEC, status: 3 }, 5.1, 'status is not a field'],
      [{ ...DEC, unitQuantity: 0 }, 0, 'more than 0'],
    ];
    for (const [charge, totalAmount, why] of bad) {
      const args = { charges: [charge], totalAmount };
      expect((await check(args)).problems.join(' ')).toContain(why);
      const r = await run('autotask_create_contract_charges', args);
      expect(r.isError).toBe(true);
      expect(r.text).toContain('No charge was added');
    }
    expect(writes()).toEqual([]);
  });

  it('refuses a copied material code that has been switched off since', async () => {
    mockRoutes({ ...base, 'POST /BillingCodes/query': items({ id: 40, name: 'Goods', isActive: false }) });
    expect((await check({ charges: [DEC], totalAmount: 5.1 })).problems[0]).toContain('copied from the last charge, is not active');
  });

  it('warns about a date outside the contract', async () => {
    mockRoutes(base);
    expect((await check({ charges: [{ ...DEC, datePurchased: '2031-01-31' }], totalAmount: 5.1 })).warnings[0]).toContain('outside the contract');
  });

  it('stops part way, says what was added and does not read as a plain failure', async () => {
    mockRoutes({ ...base, 'POST /Contracts/10/Charges': { itemId: 200 }, 'POST /Contracts/11/Charges': new Status(400) });
    const r = await run('autotask_create_contract_charges', { charges: [DEC, TWO], totalAmount: 25.1 });
    expect(r.isError).toBe(false);
    expect(r.data).toMatchObject({ complete: false, added: [{ id: 200 }], failed: { maybeSaved: false }, notSent: [] });
    expect(r.message).toContain('Do NOT send the whole list again');
  });

  it('is a plain error when the first is refused, since nothing was saved', async () => {
    mockRoutes({ ...base, 'POST /Contracts/10/Charges': new Status(400) });
    expect((await run('autotask_create_contract_charges', { charges: [DEC], totalAmount: 5.1 })).isError).toBe(true);
  });
});

describe('changing and deleting', () => {
  const open = { ...base, 'POST /ContractCharges/query': items({ ...LAST, isBilled: false }) };

  it('sends only what changes, through the contract', async () => {
    mockRoutes({ ...open, 'PATCH /Contracts/10/Charges': {} });
    const r = await run('autotask_update_contract_charge', { chargeId: 100, companyName: 'Example One', unitPrice: 4, datePurchased: '2026-11-30' });
    expect(r.data.changes).toEqual([{ field: 'unitPrice', from: 3.39, to: 4 }]);
    expect(writes()).toEqual([{ method: 'PATCH', path: '/Contracts/10/Charges', body: { id: 100, unitPrice: 4 } }]);
  });

  it('deletes an unbilled charge', async () => {
    mockRoutes({ ...open, 'DELETE /Contracts/10/Charges/100': {} });
    expect((await run('autotask_delete_contract_charge', { chargeId: 100, companyName: 'Example One' })).data.deleted).toBe(true);
  });

  it('refuses a billed charge, the wrong client and no change', async () => {
    mockRoutes(base);
    expect((await check({ chargeId: 100, companyName: 'Example One', unitPrice: 4 })).problems[0]).toContain('has been billed');
    expect((await run('autotask_delete_contract_charge', { chargeId: 100, companyName: 'Example One' })).isError).toBe(true);
    mockRoutes(open);
    expect((await check({ action: 'delete', chargeId: 100, companyName: 'Example Two' })).problems[0]).toContain('belongs to');
    expect((await check({ chargeId: 100, companyName: 'Example One', unitPrice: 3.39 })).problems[0]).toContain('Nothing to change');
    expect((await check({ chargeId: 100, companyName: 'Example One', billingCodeID: 42 })).problems[0]).toContain('is not active');
    expect(writes()).toEqual([]);
  });
});

it('lists newest first with the client, and needs a filter', async () => {
  mockRoutes({ ...base, 'POST /ContractCharges/query': items({ ...LAST, id: 90, datePurchased: '2026-10-31T00:00:00Z' }, LAST) });
  const r = await run('autotask_list_contract_charges', { contractID: 10 });
  expect(r.data.map((c: any) => [c.id, c.company])).toEqual([[100, 'Example One'], [90, 'Example One']]);
  expect((await run('autotask_list_contract_charges', {})).isError).toBe(true);
});
