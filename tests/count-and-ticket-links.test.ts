// autotask_count_tickets, ticket additional contacts / configuration items, and
// applying a checklist library. Each test drives callTool() against the real
// AutotaskService with fetch mocked, and asserts on the route and body sent:
// a test that only checks the return value passes against a wrong route too.

jest.mock('autotask-node', () => ({
  AutotaskClient: {
    create: jest.fn().mockRejectedValue(new Error('Mock: Cannot connect to Autotask API'))
  }
}));

import { AutotaskService } from '../src/services/autotask.service';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { TOOL_DEFINITIONS, TOOL_CATEGORIES } from '../src/handlers/tool.definitions';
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

const BASE = '/ATServicesRest/v1.0';

function okResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function errorResponse(status: number, body: unknown): Response {
  return {
    ok: false,
    status,
    statusText: 'Error',
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function mockFetch(...responses: Response[]): jest.SpyInstance {
  const spy = jest.spyOn(global, 'fetch' as any);
  for (const r of responses) spy.mockResolvedValueOnce(r);
  return spy;
}

function routes(fetchMock: jest.SpyInstance): string[] {
  return fetchMock.mock.calls.map(
    (c: any[]) => `${(c[1] as RequestInit).method} ${new URL(c[0] as string).pathname}`
  );
}

function body(fetchMock: jest.SpyInstance, i = 0): any {
  return JSON.parse((fetchMock.mock.calls[i][1] as RequestInit).body as string);
}

function handler(): AutotaskToolHandler {
  return new AutotaskToolHandler(new AutotaskService(config, logger), logger);
}

function parse(result: { content: Array<{ text: string }> }): any {
  return JSON.parse(result.content[0].text);
}

beforeEach(() => {
  _resetZoneUrlCache();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('tool definitions', () => {
  const byName = new Map(TOOL_DEFINITIONS.map(t => [t.name, t]));

  test.each([
    'autotask_count_tickets',
    'autotask_search_checklist_libraries',
    'autotask_list_ticket_additional_contacts',
    'autotask_list_ticket_additional_configuration_items',
  ])('%s is read-only', name => {
    expect(byName.get(name)?.annotations?.readOnlyHint).toBe(true);
  });

  test.each([
    ['autotask_add_ticket_additional_contact', false],
    ['autotask_add_ticket_additional_configuration_item', false],
    ['autotask_apply_ticket_checklist_library', false],
    ['autotask_remove_ticket_additional_contact', true],
    ['autotask_remove_ticket_additional_configuration_item', true],
  ])('%s is a write with destructiveHint %s', (name, destructive) => {
    const a = byName.get(name as string)?.annotations;
    expect(a?.readOnlyHint).toBe(false);
    expect(a?.destructiveHint).toBe(destructive);
  });

  test('count_tickets takes exactly the search filters, without paging', () => {
    const search = Object.keys(byName.get('autotask_search_tickets')!.inputSchema.properties);
    const count = Object.keys(byName.get('autotask_count_tickets')!.inputSchema.properties);
    expect(count).toEqual(search.filter(k => k !== 'page' && k !== 'pageSize'));
  });

  test('every new tool is in the tickets category', () => {
    for (const name of [
      'autotask_count_tickets',
      'autotask_search_checklist_libraries',
      'autotask_apply_ticket_checklist_library',
      'autotask_list_ticket_additional_contacts',
      'autotask_add_ticket_additional_contact',
      'autotask_remove_ticket_additional_contact',
      'autotask_list_ticket_additional_configuration_items',
      'autotask_add_ticket_additional_configuration_item',
      'autotask_remove_ticket_additional_configuration_item',
    ]) {
      expect(byName.has(name)).toBe(true);
      expect(TOOL_CATEGORIES.tickets.tools).toContain(name);
    }
  });
});

describe('autotask_count_tickets', () => {
  test('POSTs the search filters to /Tickets/query/count and returns the count', async () => {
    const fetchMock = mockFetch(okResponse({ queryCount: 1234 }));
    const result = await handler().callTool('autotask_count_tickets', { companyID: 0, queueID: 8 });

    expect(result.isError).toBeFalsy();
    expect(parse(result).data).toBe(1234);
    expect(routes(fetchMock)).toEqual([`POST ${BASE}/Tickets/query/count`]);
    expect(body(fetchMock).filter).toEqual(
      expect.arrayContaining([
        { op: 'noteq', field: 'status', value: 5 },
        { op: 'eq', field: 'queueID', value: 8 },
        { op: 'eq', field: 'companyID', value: 0 },
      ])
    );
    expect(body(fetchMock)).not.toHaveProperty('MaxRecords');
  });

  test('a count of zero is a result, not a not-found error', async () => {
    mockFetch(okResponse({ queryCount: 0 }));
    const result = await handler().callTool('autotask_count_tickets', { status: 1 });
    expect(result.isError).toBeFalsy();
    expect(parse(result).data).toBe(0);
  });

  test('builds the same filter as autotask_search_tickets', async () => {
    const args = { status: 1, assignedResourceID: 29, createdAfter: '2026-01-01' };
    const fetchMock = mockFetch(okResponse({ items: [] }), okResponse({ queryCount: 0 }));
    const h = handler();
    await h.callTool('autotask_search_tickets', args);
    await h.callTool('autotask_count_tickets', args);
    expect(body(fetchMock, 1).filter).toEqual(body(fetchMock, 0).filter);
  });

  test('a response without queryCount is an error, not a count of 0', async () => {
    mockFetch(okResponse({}));
    const result = await handler().callTool('autotask_count_tickets', { status: 1 });
    expect(result.isError).toBe(true);
    expect(parse(result).error).toMatch(/queryCount/);
  });
});

describe('ticket additional contacts', () => {
  test('add POSTs to /Tickets/{id}/AdditionalContacts', async () => {
    const fetchMock = mockFetch(okResponse({ itemId: 77 }));
    const result = await handler().callTool('autotask_add_ticket_additional_contact', { ticketId: 1001, contactId: 30 });

    expect(result.isError).toBeFalsy();
    expect(routes(fetchMock)).toEqual([`POST ${BASE}/Tickets/1001/AdditionalContacts`]);
    expect(body(fetchMock)).toEqual({ ticketID: 1001, contactID: 30 });
  });

  test('list queries TicketAdditionalContacts by ticketID; an empty list is not an error', async () => {
    const fetchMock = mockFetch(okResponse({ items: [] }));
    const result = await handler().callTool('autotask_list_ticket_additional_contacts', { ticketId: 1001 });

    expect(result.isError).toBeFalsy();
    // First call only: array results then warm the name caches (enhanceItems).
    expect(routes(fetchMock)[0]).toBe(`POST ${BASE}/TicketAdditionalContacts/query`);
    expect(body(fetchMock).filter).toEqual([{ op: 'eq', field: 'ticketID', value: 1001 }]);
  });

  test('remove finds the link row by contact, then DELETEs it through the ticket', async () => {
    const fetchMock = mockFetch(
      okResponse({ items: [{ id: 77, ticketID: 1001, contactID: 30 }] }),
      okResponse({})
    );
    const result = await handler().callTool('autotask_remove_ticket_additional_contact', { ticketId: 1001, contactId: 30 });

    expect(result.isError).toBeFalsy();
    expect(routes(fetchMock)).toEqual([
      `POST ${BASE}/TicketAdditionalContacts/query`,
      `DELETE ${BASE}/Tickets/1001/AdditionalContacts/77`,
    ]);
    expect(body(fetchMock).filter).toEqual([
      { op: 'eq', field: 'ticketID', value: 1001 },
      { op: 'eq', field: 'contactID', value: 30 },
    ]);
  });

  test('remove of a contact that is not on the ticket deletes nothing and says what to do', async () => {
    const fetchMock = mockFetch(okResponse({ items: [] }));
    const result = await handler().callTool('autotask_remove_ticket_additional_contact', { ticketId: 1001, contactId: 30 });

    expect(result.isError).toBe(true);
    expect(parse(result).error).toMatch(/not an additional contact.*autotask_list_ticket_additional_contacts/);
    expect(routes(fetchMock)).toEqual([`POST ${BASE}/TicketAdditionalContacts/query`]);
  });

  test('remove ignores a row for another contact even if Autotask returns one', async () => {
    const fetchMock = mockFetch(okResponse({ items: [{ id: 78, ticketID: 1001, contactID: 31 }] }));
    const result = await handler().callTool('autotask_remove_ticket_additional_contact', { ticketId: 1001, contactId: 30 });

    expect(result.isError).toBe(true);
    expect(routes(fetchMock)).toHaveLength(1);
  });

  test('a missing contactId is rejected before any call to Autotask', async () => {
    const fetchMock = mockFetch();
    const result = await handler().callTool('autotask_add_ticket_additional_contact', { ticketId: 1001 });

    expect(result.isError).toBe(true);
    expect(parse(result).error).toMatch(/contactId must be a positive integer.*autotask_search_contacts/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('an Autotask rejection keeps the vendor message and adds the likely rule', async () => {
    mockFetch(errorResponse(500, { errors: ['Contact does not belong to the ticket company.'] }));
    const result = await handler().callTool('autotask_add_ticket_additional_contact', { ticketId: 1001, contactId: 30 });

    expect(result.isError).toBe(true);
    const err = parse(result).error;
    expect(err).toMatch(/Contact does not belong/);
    expect(err).toMatch(/must belong to the ticket's company/);
  });
});

describe('ticket additional configuration items', () => {
  test('add POSTs to /Tickets/{id}/AdditionalConfigurationItems', async () => {
    const fetchMock = mockFetch(okResponse({ itemId: 88 }));
    const result = await handler().callTool('autotask_add_ticket_additional_configuration_item', { ticketId: 1001, configurationItemId: 555 });

    expect(result.isError).toBeFalsy();
    expect(routes(fetchMock)).toEqual([`POST ${BASE}/Tickets/1001/AdditionalConfigurationItems`]);
    expect(body(fetchMock)).toEqual({ ticketID: 1001, configurationItemID: 555 });
  });

  test('list queries TicketAdditionalConfigurationItems by ticketID', async () => {
    const fetchMock = mockFetch(okResponse({ items: [{ id: 88, ticketID: 1001, configurationItemID: 555 }] }));
    const result = await handler().callTool('autotask_list_ticket_additional_configuration_items', { ticketId: 1001 });

    expect(result.isError).toBeFalsy();
    expect(routes(fetchMock)[0]).toBe(`POST ${BASE}/TicketAdditionalConfigurationItems/query`);
  });

  test('remove finds the link row by CI, then DELETEs it through the ticket', async () => {
    const fetchMock = mockFetch(
      okResponse({ items: [{ id: 88, ticketID: 1001, configurationItemID: 555 }] }),
      okResponse({})
    );
    const result = await handler().callTool('autotask_remove_ticket_additional_configuration_item', { ticketId: 1001, configurationItemId: 555 });

    expect(result.isError).toBeFalsy();
    expect(routes(fetchMock)).toEqual([
      `POST ${BASE}/TicketAdditionalConfigurationItems/query`,
      `DELETE ${BASE}/Tickets/1001/AdditionalConfigurationItems/88`,
    ]);
  });

  test('remove of a CI that is not on the ticket deletes nothing', async () => {
    const fetchMock = mockFetch(okResponse({ items: [] }));
    const result = await handler().callTool('autotask_remove_ticket_additional_configuration_item', { ticketId: 1001, configurationItemId: 555 });

    expect(result.isError).toBe(true);
    expect(parse(result).error).toMatch(/not an additional configuration item/);
    expect(routes(fetchMock)).toHaveLength(1);
  });
});

describe('checklist libraries', () => {
  test('search defaults to active libraries', async () => {
    const fetchMock = mockFetch(okResponse({ items: [{ id: 4, name: 'New starter', isActive: true }] }));
    const result = await handler().callTool('autotask_search_checklist_libraries', { name: 'starter' });

    expect(result.isError).toBeFalsy();
    expect(routes(fetchMock)[0]).toBe(`POST ${BASE}/ChecklistLibraries/query`);
    expect(body(fetchMock).filter).toEqual([
      { op: 'contains', field: 'name', value: 'starter' },
      { op: 'eq', field: 'isActive', value: true },
    ]);
  });

  test('search with activeOnly false and no name sends the match-all sentinel', async () => {
    const fetchMock = mockFetch(okResponse({ items: [{ id: 4 }] }));
    await handler().callTool('autotask_search_checklist_libraries', { activeOnly: false });
    expect(body(fetchMock).filter).toEqual([{ op: 'gte', field: 'id', value: 0 }]);
  });

  test('apply POSTs to /Tickets/{id}/ChecklistLibraries', async () => {
    const fetchMock = mockFetch(okResponse({ itemId: 9 }));
    const result = await handler().callTool('autotask_apply_ticket_checklist_library', { ticketId: 1001, checklistLibraryId: 4 });

    expect(result.isError).toBeFalsy();
    expect(routes(fetchMock)).toEqual([`POST ${BASE}/Tickets/1001/ChecklistLibraries`]);
    expect(body(fetchMock)).toEqual({ ticketID: 1001, checklistLibraryID: 4 });
  });

  test('apply with a non-integer library ID is rejected before any call', async () => {
    const fetchMock = mockFetch();
    const result = await handler().callTool('autotask_apply_ticket_checklist_library', { ticketId: 1001, checklistLibraryId: '4' });

    expect(result.isError).toBe(true);
    expect(parse(result).error).toMatch(/checklistLibraryId must be a positive integer.*autotask_search_checklist_libraries/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
