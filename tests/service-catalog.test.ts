// Services and service bundles: what the checks refuse, what each write sends, and how a write that
// Autotask only partly applied is reported. Also the time entry "append to resolution" option, the
// project number search and field lookups for project tasks. fetch is mocked by route.

import { AutotaskService } from '../src/services/autotask.service';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { TOOL_DEFINITIONS, TOOL_CATEGORIES } from '../src/handlers/tool.definitions';
import { CATALOG_TOOLS } from '../src/handlers/catalog.tools';
import { resolveFieldInfoEntity } from '../src/utils/field-info-entity';
import { Logger } from '../src/utils/logger';
import type { McpServerConfig } from '../src/types/mcp';
import { _resetZoneUrlCache } from '../src/utils/config';

const logger = new Logger('error');
const config: McpServerConfig = {
  name: 'test-server',
  version: '0.0.0',
  autotask: {
    username: 'user@example.com',
    secret: 'secret',
    integrationCode: 'integration-code',
    apiUrl: 'https://webservices2.autotask.net/ATServicesRest/',
  },
};

type Call = { method: string; path: string; body: any };
type Answer = unknown | ((call: Call) => unknown);
class Status { constructor(readonly status: number, readonly body: unknown = { errors: ['refused'] }) {} }

let calls: Call[];

/** Answers by "METHOD /path"; anything else is an empty query result. */
function mockRoutes(routes: Record<string, Answer>): void {
  calls = [];
  jest.spyOn(global, 'fetch' as any).mockImplementation((async (url: string, init: RequestInit) => {
    const path = decodeURIComponent(new URL(url).pathname).replace('/ATServicesRest/v1.0', '');
    const call = { method: String(init.method), path, body: init.body ? JSON.parse(init.body as string) : undefined };
    calls.push(call);
    const route = routes[`${call.method} ${path}`];
    const answer = route === undefined ? { items: [], pageDetails: {} } : typeof route === 'function' ? route(call) : route;
    const status = answer instanceof Status ? answer.status : 200;
    const text = JSON.stringify(answer instanceof Status ? answer.body : answer);
    return { ok: status < 400, status, statusText: 'x', headers: { get: () => null }, text: async () => text };
  }) as any);
}

const writes = () => calls.filter(c => c.method !== 'GET' && !/\/query(\/count)?$/.test(c.path));

async function run(name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string; data: any; message: string }> {
  const handler = new AutotaskToolHandler(new AutotaskService(config, logger), logger);
  const result = await handler.callTool(name, args) as any;
  const text = result.content[0].text as string;
  let parsed: any = {};
  try { parsed = JSON.parse(text); } catch { /* plain text error */ }
  return { isError: result.isError === true, text, data: parsed.data, message: parsed.message ?? text };
}

const SERVICE = { id: 7, name: 'Managed Backup', unitPrice: 10, unitCost: 4, billingCodeID: 30, periodType: 2, isActive: true, description: '' };
const BUNDLE = { id: 9, name: 'Gold', unitPrice: 50, billingCodeID: 30, periodType: 2, isActive: true };
const FIELDS = { fields: [{ name: 'periodType', isPickList: true, picklistValues: [{ value: '2', label: 'Monthly', isActive: true }, { value: '9', label: 'Old', isActive: false }] }] };

const base: Record<string, Answer> = {
  'GET /Services/7': { item: SERVICE },
  'GET /ServiceBundles/9': { item: BUNDLE },
  'GET /BillingCodes/30': { item: { id: 30, name: 'Recurring', isActive: true, useType: 5 } },
  'GET /Services/entityInformation/fields': FIELDS,
  'GET /ServiceBundles/entityInformation/fields': FIELDS,
  'POST /ContractServices/query/count': { queryCount: 3 },
  'POST /ContractServiceBundles/query/count': { queryCount: 0 },
};
const NEW_SERVICE = { name: 'New  Service', unitPrice: 5, periodType: 2, billingCodeID: 30 };

beforeEach(() => _resetZoneUrlCache());
afterEach(() => jest.restoreAllMocks());

describe('definitions', () => {
  it('lists every catalogue tool once, in its category, and marks only the checks and list read-only', () => {
    for (const t of CATALOG_TOOLS) {
      expect(TOOL_DEFINITIONS.filter(d => d.name === t.name)).toHaveLength(1);
      expect(TOOL_CATEGORIES.products_and_services.tools).toContain(t.name);
      expect(t.annotations?.readOnlyHint).toBe(/_check_|_list_/.test(t.name));
    }
    expect(CATALOG_TOOLS.some(t => t.name === 'autotask_delete_service')).toBe(false);
  });
});

describe('creating a service', () => {
  it('sends the tidied fields, active by default', async () => {
    mockRoutes({ ...base, 'POST /Services': { itemId: 70 } });
    const r = await run('autotask_create_service', { ...NEW_SERVICE, sku: ' ' });
    expect(r.isError).toBe(false);
    expect(r.data.id).toBe(70);
    expect(writes()).toEqual([{ method: 'POST', path: '/Services', body: { isActive: true, ...NEW_SERVICE, name: 'New Service' } }]);
  });

  it('refuses a name that exists, whatever its case or spacing, and sends nothing', async () => {
    mockRoutes({ ...base, 'POST /Services/query': { items: [{ ...SERVICE, isActive: false }], pageDetails: {} } });
    const args = { ...NEW_SERVICE, name: 'managed   BACKUP' };
    const check = await run('autotask_check_service', args);
    expect(check.data).toMatchObject({ canProceed: false, action: 'create', existing: [{ id: 7 }] });
    expect(check.data.problems[0]).toContain('ID 7, switched off');
    const create = await run('autotask_create_service', args);
    expect(create.isError).toBe(true);
    expect(create.text).toContain('Nothing was changed');
    expect(writes()).toEqual([]);
  });

  it('refuses missing fields, unknown fields, an unused period and a missing billing code', async () => {
    mockRoutes({ ...base, 'GET /BillingCodes/31': new Status(404) });
    expect((await run('autotask_check_service', { name: 'A' })).data.problems.join(' ')).toMatch(/unitPrice is required.*periodType is required.*billingCodeID is required/);
    expect((await run('autotask_check_service', { ...NEW_SERVICE, markupRate: 2 })).data.problems[0]).toContain('markupRate');
    const r = await run('autotask_check_service', { ...NEW_SERVICE, periodType: 9, billingCodeID: 31 });
    expect(r.data.problems).toEqual(['Billing code 31 was not found.', 'periodType 9 is not valid. Use one of: 2 (Monthly).']);
  });
});

describe('updating a service', () => {
  it('shows old and new values and warns about the price before anything is sent', async () => {
    mockRoutes(base);
    const r = await run('autotask_check_service', { serviceId: 7, unitPrice: 12, name: 'Managed Backup' });
    expect(r.data).toMatchObject({ canProceed: true, action: 'update', summary: ['unitPrice: 10 -> 12'], changes: [{ field: 'unitPrice', from: 10, to: 12 }] });
    expect(r.data.warnings[0]).toMatch(/PRICE CHANGE \(unitPrice\)\. 3 contract lines use it now/);
    expect(writes()).toEqual([]);
  });

  it('sends only what changes and confirms it', async () => {
    let saved: any = SERVICE;
    mockRoutes({
      ...base,
      'GET /Services/7': () => ({ item: saved }),
      'PATCH /Services': (c: Call) => { saved = { ...saved, ...c.body }; return { itemId: 7 }; },
    });
    const r = await run('autotask_update_service', { serviceId: 7, currentName: 'managed backup', unitPrice: 12, isActive: false, unitCost: 4 });
    expect(r.data).toMatchObject({ updated: true, verified: true, notApplied: [] });
    expect(writes()).toHaveLength(1);
    expect(writes()[0].body).toEqual({ id: 7, unitPrice: 12, isActive: false });
  });

  it('names a field Autotask ignored', async () => {
    mockRoutes({ ...base, 'PATCH /Services': { itemId: 7 } });
    const r = await run('autotask_update_service', { serviceId: 7, currentName: 'managed backup', unitCost: 6 });
    expect(r.data).toMatchObject({ verified: false, notApplied: [{ field: 'unitCost', requested: 6, actual: 4 }] });
    expect(r.message).toContain('did NOT apply: unitCost');
  });

  it('reports a saved update whose read-back failed as saved, not as an error', async () => {
    let patched = false;
    mockRoutes({
      ...base,
      'GET /Services/7': () => (patched ? new Status(403) : { item: SERVICE }),
      'PATCH /Services': () => { patched = true; return { itemId: 7 }; },
    });
    const r = await run('autotask_update_service', { serviceId: 7, currentName: 'managed backup', unitPrice: 12 });
    expect(r.isError).toBe(false);
    expect(r.data).toMatchObject({ updated: true, verified: false });
  });

  it('never falls back to PUT, which would blank the other fields', async () => {
    mockRoutes({ ...base, 'PATCH /Services': new Status(404), 'PATCH /Services/7': new Status(404) });
    expect((await run('autotask_update_service', { serviceId: 7, currentName: 'managed backup', unitPrice: 12 })).isError).toBe(true);
    expect(calls.some(c => c.method === 'PUT')).toBe(false);
  });

  it('needs the current name to match, so a wrong ID is caught', async () => {
    mockRoutes(base);
    expect((await run('autotask_check_service', { serviceId: 7, currentName: 'Other', unitPrice: 1 })).data.problems[0]).toContain('is named "Managed Backup"');
    expect((await run('autotask_update_service', { serviceId: 7, unitPrice: 1 })).text).toContain('currentName is required');
    expect((await run('autotask_delete_service_bundle', { serviceBundleId: 9, currentName: 'Silver' })).isError).toBe(true);
    expect(writes()).toEqual([]);
  });

  it('refuses no change, a period change and an unknown service', async () => {
    mockRoutes({ ...base, 'GET /Services/8': new Status(404) });
    const unchanged = (await run('autotask_check_service', { serviceId: 7 })).data;
    expect(unchanged.problems[0]).toContain('Nothing to change');
    expect(unchanged.record).toMatchObject({ name: 'Managed Backup', unitPrice: 10, unitCost: 4, contractLines: 3 });
    expect((await run('autotask_check_service', { serviceId: 7, periodType: 2 })).data.problems[0]).toContain('cannot be changed');
    expect((await run('autotask_check_service', { serviceId: 8, unitPrice: 1 })).data.problems[0]).toContain('not found');
  });
});

describe('service bundles', () => {
  const rows = { 'POST /ServiceBundleServices/query': { items: [{ id: 90, serviceBundleID: 9, serviceID: 7 }], pageDetails: {} } };

  it('creates without a unit price', async () => {
    mockRoutes({ ...base, 'POST /ServiceBundles': { itemId: 91 } });
    const r = await run('autotask_create_service_bundle', { name: 'Silver', periodType: 2, billingCodeID: 30 });
    expect(r.data.id).toBe(91);
  });

  it('refuses to delete a bundle a contract uses', async () => {
    mockRoutes({ ...base, 'POST /ContractServiceBundles/query/count': { queryCount: 1 } });
    expect((await run('autotask_check_service_bundle', { action: 'delete', serviceBundleId: 9 })).data.canProceed).toBe(false);
    expect((await run('autotask_delete_service_bundle', { serviceBundleId: 9, currentName: 'Gold' })).isError).toBe(true);
    expect(writes()).toEqual([]);
  });

  it('deletes an unused bundle', async () => {
    mockRoutes({ ...base, 'DELETE /ServiceBundles/9': {} });
    expect((await run('autotask_delete_service_bundle', { serviceBundleId: 9, currentName: 'Gold' })).data.deleted).toBe(true);
    expect(writes()).toEqual([{ method: 'DELETE', path: '/ServiceBundles/9', body: undefined }]);
  });

  it('adds a service through the bundle, once only', async () => {
    mockRoutes({ ...base, 'POST /ServiceBundles/9/Services': { itemId: 92 } });
    expect((await run('autotask_add_service_to_bundle', { serviceBundleId: 9, serviceId: 7 })).data.bundleServiceId).toBe(92);
    expect(writes()[0].body).toMatchObject({ serviceBundleID: 9, serviceID: 7 });
    mockRoutes({ ...base, ...rows });
    expect((await run('autotask_check_service_bundle', { action: 'add_service', serviceBundleId: 9, serviceId: 7 })).data.problems[0]).toContain('already in bundle');
  });

  it('removes a row of that bundle only', async () => {
    mockRoutes({ ...base, ...rows, 'DELETE /ServiceBundles/9/Services/90': {} });
    const r = await run('autotask_remove_service_from_bundle', { serviceBundleId: 9, bundleServiceId: 90 });
    expect(r.message).toContain('Remove service 7 "Managed Backup" from bundle 9 "Gold"');
    expect((await run('autotask_remove_service_from_bundle', { serviceBundleId: 9, bundleServiceId: 7 })).isError).toBe(true);
    expect(writes()).toHaveLength(1);
  });
});

describe('time entry appendToResolution', () => {
  const entry = { taskID: undefined, ticketID: 5, resourceID: 1, roleID: 2, dateWorked: '2026-12-01', hoursWorked: 1, summaryNotes: 'Replaced the disk.', internalNotes: 'private' };
  const ticket = (resolution: string | null) => ({ 'GET /Tickets/5': { item: { id: 5, resolution } }, 'POST /TimeEntries': { itemId: 55 }, 'PATCH /Tickets': { itemId: 5 } });

  it('adds only the summary notes, after a blank line, and never sends the option to Autotask', async () => {
    mockRoutes(ticket('Checked the logs.'));
    const r = await run('autotask_create_time_entry', { ...entry, appendToResolution: true });
    expect(r.data).toEqual({ timeEntryId: 55, resolutionAppended: true });
    const [post, patch] = writes();
    expect(post.path).toBe('/TimeEntries');
    expect(post.body).not.toHaveProperty('appendToResolution');
    expect(patch.body).toMatchObject({ id: 5, resolution: 'Checked the logs.\r\n\r\nReplaced the disk.' });
  });

  it('leaves the resolution alone without the option', async () => {
    mockRoutes(ticket('x'));
    expect((await run('autotask_create_time_entry', { ...entry, appendToResolution: false })).data).toBe(55);
    expect(writes()).toHaveLength(1);
  });

  it('reports a failed append without failing the saved entry', async () => {
    mockRoutes({ ...ticket(null), 'PATCH /Tickets': new Status(403) });
    const r = await run('autotask_create_time_entry', { ...entry, appendToResolution: true });
    expect(r.isError).toBe(false);
    expect(r.data).toMatchObject({ timeEntryId: 55, resolutionAppended: false });
    expect(r.message).toContain('Do NOT create the time entry again');
  });

  it('refuses a task entry, empty notes and a resolution that would be too long, before creating anything', async () => {
    mockRoutes(ticket('x'.repeat(31990)));
    for (const bad of [{ ticketID: undefined, taskID: 6 }, { summaryNotes: ' ' }, {}]) {
      const args = { ...entry, appendToResolution: true, ...bad };
      expect((await run('autotask_check_time_entry', args)).data.canCreate).toBe(false);
      expect((await run('autotask_create_time_entry', args)).isError).toBe(true);
    }
    expect(writes()).toEqual([]);
  });
});

describe('lookups', () => {
  it('finds projects by number', async () => {
    mockRoutes({});
    await run('autotask_search_projects', { projectNumber: ' P2026 ' });
    expect(calls[0].body.filter).toEqual([{ op: 'beginsWith', field: 'projectNumber', value: 'P2026' }]);
  });

  it('reads project task fields from Tasks', async () => {
    expect(['ProjectTasks', 'task', 'Project Tasks', 'tickets', 'Made Up'].map(resolveFieldInfoEntity)).toEqual(['Tasks', 'Tasks', 'Tasks', 'Tickets', 'Made Up']);
    mockRoutes({ 'GET /Tasks/entityInformation/fields': { fields: [{ name: 'status' }] } });
    expect((await run('autotask_get_field_info', { entityType: 'ProjectTasks' })).data).toHaveLength(1);
  });
});
