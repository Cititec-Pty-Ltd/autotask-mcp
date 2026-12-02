// autotask_complete_ticket: one call logs the time entry (its summary is the customer-visible
// write-up) and then sets the ticket's status, assigning an unassigned ticket to the person who
// logged the time. fetch is routed by method and path, and every request is recorded.

jest.mock('autotask-node', () => ({
  AutotaskClient: {
    create: jest.fn().mockRejectedValue(new Error('Mock: Cannot connect to Autotask API'))
  }
}));

import { AutotaskToolHandler, completeTicketTimes } from '../src/handlers/tool.handler';
import { TOOL_DEFINITIONS, TOOL_CATEGORIES } from '../src/handlers/tool.definitions';
import { AutotaskService } from '../src/services/autotask.service';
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

const STATUS_FIELDS = [{
  name: 'status', isPickList: true,
  picklistValues: [
    { value: 1, label: 'New', isActive: true },
    { value: 5, label: 'Complete', isActive: true },
    { value: 31, label: 'Waiting Customer', isActive: true },
  ],
}];

function respond(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status >= 400 ? 'Error' : 'OK',
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

interface Call { method: string; path: string; body?: any }

/** A fake Autotask. `ticket` is what GET /Tickets/1001 returns; `patchStatus` answers the ticket update. */
function fakeAutotask(ticket: Record<string, unknown>, patchStatus = 200): Call[] {
  const calls: Call[] = [];
  jest.spyOn(global, 'fetch' as any).mockImplementation(async (url: any, init: any) => {
    const u = new URL(String(url));
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: u.pathname.replace('/ATServicesRest/v1.0', ''), body });
    if (u.pathname.endsWith('/Tickets/entityInformation/fields')) return respond(200, { fields: STATUS_FIELDS });
    if (method === 'GET' && /\/Tickets\/1001$/.test(u.pathname)) return respond(200, { item: { id: 1001, ticketNumber: 'T20261202.0083', ...ticket } });
    if (method === 'POST' && u.pathname.endsWith('/Tickets/query')) return respond(200, { items: [{ id: 1001, ticketNumber: 'T20261202.0083', ...ticket }] });
    if (method === 'POST' && u.pathname.endsWith('/TimeEntries')) return respond(200, { itemId: 9001 });
    if (method === 'PATCH' && u.pathname.endsWith('/Tickets')) {
      return patchStatus === 200 ? respond(200, { itemId: 1001 }) : respond(patchStatus, { errors: ['Ticket cannot be completed'] });
    }
    throw new Error(`Unrouted ${method} ${u.pathname}`);
  });
  return calls;
}

function handler(): AutotaskToolHandler {
  return new AutotaskToolHandler(new AutotaskService(config, logger), logger);
}

function parse(result: { content: Array<{ text: string }> }): any {
  return JSON.parse(result.content[0].text);
}

const ARGS = {
  ticketId: 1001, hoursWorked: 0.25, dateWorked: '2026-12-02',
  summaryNotes: '  Gave Kirsty full access to the mailbox.  ', resourceID: 29682886, roleID: 7,
};

const writes = (calls: Call[]) => calls.filter(c => c.method !== 'GET' && !c.path.endsWith('/query'));

const NOW = new Date('2026-12-02T05:40:00Z');

beforeEach(() => {
  _resetZoneUrlCache();
  jest.spyOn(AutotaskToolHandler.prototype, 'now').mockReturnValue(NOW);
});
afterEach(() => jest.restoreAllMocks());

describe('autotask_complete_ticket definition', () => {
  test('is a non-destructive, non-idempotent write in the tickets category', () => {
    const def = TOOL_DEFINITIONS.find(t => t.name === 'autotask_complete_ticket')!;
    expect(def.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    expect(def.inputSchema.required).toEqual(['ticketId', 'hoursWorked', 'dateWorked', 'summaryNotes']);
    expect(TOOL_CATEGORIES.tickets.tools).toContain('autotask_complete_ticket');
  });
});

describe('autotask_complete_ticket', () => {
  test('logs the time entry, then completes and assigns an unassigned ticket', async () => {
    const calls = fakeAutotask({ status: 1, assignedResourceID: null });
    const result = await handler().callTool('autotask_complete_ticket', { ...ARGS, internalNotes: 'HR matter' });

    expect(result.isError).toBeFalsy();
    const w = writes(calls);
    expect(w.map(c => `${c.method} ${c.path}`)).toEqual(['POST /TimeEntries', 'PATCH /Tickets']);
    expect(w[0].body).toEqual({
      ticketID: 1001, resourceID: 29682886, roleID: 7, dateWorked: '2026-12-02', hoursWorked: 0.25,
      startDateTime: '2026-12-02T05:25:00Z', endDateTime: '2026-12-02T05:40:00Z',
      summaryNotes: 'Gave Kirsty full access to the mailbox.', internalNotes: 'HR matter',
    });
    expect(w[1].body).toEqual({ id: 1001, status: 5, assignedResourceID: 29682886, assignedResourceRoleID: 7 });
    expect(parse(result).data).toBe(9001);
    expect(parse(result).message).toContain('T20261202.0083');
  });

  test('an assigned ticket keeps its assignee; status and resolution are as given', async () => {
    const calls = fakeAutotask({ status: 1, assignedResourceID: 555, assignedResourceRoleID: 3 });
    await handler().callTool('autotask_complete_ticket', { ...ARGS, status: 31, resolution: 'Access granted' });
    const patch = writes(calls).find(c => c.method === 'PATCH')!;
    expect(patch.body).toEqual({ id: 1001, status: 31, resolution: 'Access granted' });
    expect(calls.some(c => c.path.includes('entityInformation'))).toBe(false);
  });

  test('assignIfUnassigned false leaves an unassigned ticket unassigned', async () => {
    const calls = fakeAutotask({ status: 1, assignedResourceID: null });
    await handler().callTool('autotask_complete_ticket', { ...ARGS, assignIfUnassigned: false });
    expect(writes(calls).find(c => c.method === 'PATCH')!.body).toEqual({ id: 1001, status: 5 });
  });

  test('with no roleID, uses the ticket\'s role when it is assigned to the same person', async () => {
    const calls = fakeAutotask({ status: 1, assignedResourceID: 29682886, assignedResourceRoleID: 12 });
    const { roleID: _omit, ...args } = ARGS;
    await handler().callTool('autotask_complete_ticket', args);
    expect(writes(calls)[0].body.roleID).toBe(12);
  });

  test('a failed ticket update names the time entry and says not to run it again', async () => {
    const calls = fakeAutotask({ status: 1, assignedResourceID: null }, 500);
    const result = await handler().callTool('autotask_complete_ticket', ARGS);

    expect(result.isError).toBe(true);
    expect(parse(result).error).toMatch(/Time entry 9001 \(0\.25 h\) was created on ticket T20261202\.0083, but the ticket update failed.*Do not run autotask_complete_ticket again/);
    expect(writes(calls).filter(c => c.method === 'POST' && c.path === '/TimeEntries')).toHaveLength(1);
  });

  test.each([
    [{ hoursWorked: 0 }, /hoursWorked must be a number above 0 and at most 24/],
    [{ hoursWorked: 25 }, /hoursWorked must be a number above 0 and at most 24/],
    [{ hoursWorked: '1' }, /hoursWorked must be a number/],
    [{ dateWorked: '2/12/2026' }, /dateWorked must be a date as YYYY-MM-DD/],
    [{ summaryNotes: '  ' }, /summaryNotes is required/],
    [{ resourceID: undefined }, /Give resourceID or resourceName/],
    [{ resourceID: undefined, resourceName: '   ' }, /Give resourceID or resourceName/],
    [{ status: 'Complete' }, /status must be a positive integer/],
    [{ assignIfUnassigned: 'no' }, /assignIfUnassigned must be true or false/],
    [{ internalNotes: 5 }, /internalNotes must be a string/],
    [{ dateWorked: '2026-11-20' }, /dateWorked 2026-11-20 is not today, so give startDateTime and endDateTime/],
    [{ startDateTime: 'yesterday' }, /startDateTime must be an ISO 8601 date-time/],
    [{ startDateTime: '2026-12-02T05:25:00' }, /startDateTime must be an ISO 8601 date-time with Z or an offset/],
    [{ endDateTime: '2026-12-02' }, /endDateTime must be an ISO 8601 date-time with Z or an offset/],
    [{ startDateTime: '2026-12-02T05:40:00Z', endDateTime: '2026-12-02T05:00:00Z' }, /endDateTime must be after startDateTime/],
  ])('invalid %j is refused before any request', async (bad, message) => {
    const spy = jest.spyOn(global, 'fetch' as any);
    const result = await handler().callTool('autotask_complete_ticket', { ...ARGS, ...bad });
    expect(result.isError).toBe(true);
    expect(parse(result).error).toMatch(message);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('completeTicketTimes', () => {
  test('neither given: ends now and starts hoursWorked earlier', () => {
    expect(completeTicketTimes(undefined, undefined, 0.25, '2026-12-02', NOW))
      .toEqual({ start: '2026-12-02T05:25:00Z', end: '2026-12-02T05:40:00Z' });
  });
  test('a dateWorked one day either side of today (time zones) is still today', () => {
    expect(() => completeTicketTimes(undefined, undefined, 1, '2026-12-03', NOW)).not.toThrow();
    expect(() => completeTicketTimes(undefined, undefined, 1, '2026-12-01', NOW)).not.toThrow();
  });
  test('one given: the other is hoursWorked away', () => {
    expect(completeTicketTimes('2026-11-20T01:00:00Z', undefined, 1.5, '2026-11-20', NOW))
      .toEqual({ start: '2026-11-20T01:00:00Z', end: '2026-11-20T02:30:00Z' });
    expect(completeTicketTimes(undefined, '2026-11-20T02:30:00Z', 1.5, '2026-11-20', NOW))
      .toEqual({ start: '2026-11-20T01:00:00Z', end: '2026-11-20T02:30:00Z' });
  });
  test('both given: kept as they are', () => {
    expect(completeTicketTimes('2026-11-20T01:00:00+11:00', '2026-11-20T01:20:00+11:00', 0.25, '2026-11-20', NOW))
      .toEqual({ start: '2026-11-19T14:00:00Z', end: '2026-11-19T14:20:00Z' });
  });
});
