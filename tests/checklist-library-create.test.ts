// Creating checklist libraries and adding their items: routes, bodies, the duplicate-name
// check, argument checks before any call, and the partial-failure message. fetch is mocked.

import { AutotaskService } from '../src/services/autotask.service';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { TOOL_DEFINITIONS, TOOL_CATEGORIES, CHECKLIST_LIBRARY_MAX_ITEMS } from '../src/handlers/tool.definitions';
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

const ITEMS = [
  { itemName: 'Back up the config', isImportant: true },
  { itemName: '  Telnet disabled  ' },
  { itemName: 'Two-factor on every admin', isImportant: false },
];

// What Autotask returns when the API user's security level cannot use checklist libraries.
const PERMISSION_500 = { errors: ['The logged in Resource does not have the adequate permissions to query this entity type.'] };

describe('checklist library tool definitions', () => {
  const byName = new Map(TOOL_DEFINITIONS.map(t => [t.name, t]));

  test.each(['autotask_create_checklist_library', 'autotask_add_checklist_library_items'])(
    '%s is a non-destructive, non-idempotent write in the tickets category',
    name => {
      const a = byName.get(name)?.annotations;
      expect(a?.readOnlyHint).toBe(false);
      expect(a?.destructiveHint).toBe(false);
      expect(a?.idempotentHint).toBe(false);
      expect(TOOL_CATEGORIES.tickets.tools).toContain(name);
    }
  );

  test('items are capped in the schema', () => {
    const items = (byName.get('autotask_create_checklist_library')!.inputSchema.properties as any).items;
    expect(items.minItems).toBe(1);
    expect(items.maxItems).toBe(CHECKLIST_LIBRARY_MAX_ITEMS);
  });
});

describe('autotask_create_checklist_library', () => {
  test('checks the name, creates the library, then adds each item in order', async () => {
    const fetchMock = mockFetch(
      okResponse({ items: [{ id: 3, name: 'New starter', isActive: true }] }),
      okResponse({ itemId: 77 }),
      okResponse({ itemId: 1 }),
      okResponse({ itemId: 2 }),
      okResponse({ itemId: 3 }),
    );
    const result = await handler().callTool('autotask_create_checklist_library', {
      name: ' FortiGate hardening ', description: 'Admin access', items: ITEMS,
    });

    expect(result.isError).toBeFalsy();
    expect(routes(fetchMock)).toEqual([
      `POST ${BASE}/ChecklistLibraries/query`,
      `POST ${BASE}/ChecklistLibraries`,
      `POST ${BASE}/ChecklistLibraries/77/ChecklistItems`,
      `POST ${BASE}/ChecklistLibraries/77/ChecklistItems`,
      `POST ${BASE}/ChecklistLibraries/77/ChecklistItems`,
    ]);
    expect(body(fetchMock, 0).filter).toEqual([{ op: 'eq', field: 'name', value: 'FortiGate hardening' }]);
    expect(body(fetchMock, 1)).toEqual({ name: 'FortiGate hardening', description: 'Admin access', entityType: 2, isActive: true });
    expect(body(fetchMock, 2)).toEqual({ checklistLibraryID: 77, itemName: 'Back up the config', isImportant: true });
    expect(body(fetchMock, 3)).toEqual({ checklistLibraryID: 77, itemName: 'Telnet disabled' });
    expect(body(fetchMock, 4)).toEqual({ checklistLibraryID: 77, itemName: 'Two-factor on every admin', isImportant: false });
    expect(parse(result).data).toBe(77);
    expect(parse(result).message).toContain('with 3 item(s)');
  });

  test('appliesTo and isActive map to entityType and isActive', async () => {
    const fetchMock = mockFetch(okResponse({ items: [] }), okResponse({ itemId: 5 }), okResponse({ itemId: 1 }));
    await handler().callTool('autotask_create_checklist_library', {
      name: 'Both', appliesTo: 'both', isActive: false, items: [{ itemName: 'x' }],
    });
    expect(body(fetchMock, 1)).toEqual({ name: 'Both', entityType: 0, isActive: false });
  });

  test('an existing library with the same name (any case, even inactive) stops it before any write', async () => {
    const fetchMock = mockFetch(okResponse({ items: [{ id: 9, name: 'fortigate HARDENING', isActive: false }] }));
    const result = await handler().callTool('autotask_create_checklist_library', { name: 'FortiGate hardening', items: ITEMS });

    expect(result.isError).toBe(true);
    expect(parse(result).error).toMatch(/already exists \(ID 9, inactive\).*Nothing was created/);
    expect(routes(fetchMock)).toEqual([`POST ${BASE}/ChecklistLibraries/query`]);
  });

  test.each([
    [{ items: ITEMS }, /name is required/],
    [{ name: '  ', items: ITEMS }, /name is required/],
    [{ name: 'X', items: [] }, /items must be a list of 1 to 50/],
    [{ name: 'X', items: Array.from({ length: 51 }, () => ({ itemName: 'a' })) }, /items must be a list of 1 to 50/],
    [{ name: 'X', items: [{ itemName: 'ok' }, { itemName: ' ' }] }, /items\[1\]\.itemName is required/],
    [{ name: 'X', items: [{ itemName: 'ok', isImportant: 'yes' }] }, /items\[0\]\.isImportant must be true or false/],
    [{ name: 'X', appliesTo: 'project', items: ITEMS }, /appliesTo must be/],
    [{ name: 'X', isActive: 'yes', items: ITEMS }, /isActive must be true or false/],
    [{ name: 'N'.repeat(101), items: ITEMS }, /name must be at most 100 characters/],
    [{ name: 'X', description: 'D'.repeat(501), items: ITEMS }, /description must be at most 500 characters/],
    [{ name: 'X', items: [{ itemName: 'ok' }, { itemName: 'I'.repeat(601) }] }, /items\[1\]\.itemName must be at most 600 characters/],
  ])('invalid arguments %j are refused before any call', async (args, message) => {
    const fetchMock = mockFetch();
    const result = await handler().callTool('autotask_create_checklist_library', args as any);
    expect(result.isError).toBe(true);
    expect(parse(result).error).toMatch(message);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('request shape matches the ChecklistLibraries field info: only writable fields, no nulls, no wrapper', async () => {
    const fetchMock = mockFetch(okResponse({ items: [] }), okResponse({ itemId: 5 }), okResponse({ itemId: 1 }));
    await handler().callTool('autotask_create_checklist_library', { name: 'Shape', items: [{ itemName: 'x' }] });

    const sent = body(fetchMock, 1);
    // entityType picklist: 0 Task and Ticket, 1 Task, 2 Ticket. id is read-only and never sent.
    expect(sent).toEqual({ name: 'Shape', entityType: 2, isActive: true });
    expect(Object.values(sent)).not.toContain(null);
    expect(typeof sent.entityType).toBe('number');
    expect(typeof sent.isActive).toBe('boolean');
    // Items go separately to the parent-scoped child route, never inside the library body.
    expect(routes(fetchMock)[2]).toBe(`POST ${BASE}/ChecklistLibraries/5/ChecklistItems`);
  });

  test('a permission 500 on the duplicate-name check says nothing was created and names the permission', async () => {
    const fetchMock = mockFetch(errorResponse(500, PERMISSION_500));
    const result = await handler().callTool('autotask_create_checklist_library', { name: 'FortiGate hardening', items: ITEMS });

    expect(result.isError).toBe(true);
    const error = parse(result).error as string;
    expect(error).toContain('HTTP 500: The logged in Resource does not have the adequate permissions');
    expect(error).toContain('Nothing was created: the duplicate-name check failed before the create was sent.');
    expect(error).toContain('Application-wide (Shared) Features');
    expect(routes(fetchMock)).toEqual([`POST ${BASE}/ChecklistLibraries/query`]);
  });

  test('a create failure carries Autotask\'s error and the fields sent, without credentials', async () => {
    mockFetch(okResponse({ items: [] }), errorResponse(500, { errors: ['Something went wrong'] }));
    const result = await handler().callTool('autotask_create_checklist_library', {
      name: 'FortiGate hardening', description: 'Admin access', appliesTo: 'both', items: ITEMS,
    });

    expect(result.isError).toBe(true);
    const error = parse(result).error as string;
    expect(error).toContain('POST /ChecklistLibraries failed: HTTP 500: Something went wrong');
    expect(error).toContain(
      'Sent POST /ChecklistLibraries with {"name":"FortiGate hardening","entityType":0,"isActive":true,"description":"(12 chars)"}'
    );
    expect(error).not.toContain('secret');
    expect(error).not.toContain('integration-code');
  });

  test('a permission 500 on the create names the permission', async () => {
    mockFetch(okResponse({ items: [] }), errorResponse(500, PERMISSION_500));
    const result = await handler().callTool('autotask_create_checklist_library', { name: 'X', items: ITEMS });
    expect(parse(result).error).toContain('Application-wide (Shared) Features');
  });

  test('an item failure says how many were added and how to add the rest', async () => {
    const fetchMock = mockFetch(
      okResponse({ items: [] }),
      okResponse({ itemId: 77 }),
      okResponse({ itemId: 1 }),
      errorResponse(500, { errors: ['Item name too long'] }),
    );
    const result = await handler().callTool('autotask_create_checklist_library', { name: 'FortiGate hardening', items: ITEMS });

    expect(result.isError).toBe(true);
    expect(parse(result).error).toMatch(
      /Created checklist library 77: 1 of 3 item\(s\) added; item 2 \("Telnet disabled"\) failed, and the remaining 2 were not sent\. Add them with autotask_add_checklist_library_items \(checklistLibraryId 77\)/
    );
    expect(routes(fetchMock)).toHaveLength(4);
  });
});

describe('autotask_add_checklist_library_items', () => {
  test('adds each item to the library in order', async () => {
    const fetchMock = mockFetch(okResponse({ itemId: 1 }), okResponse({ itemId: 2 }));
    const result = await handler().callTool('autotask_add_checklist_library_items', {
      checklistLibraryId: 77, items: ITEMS.slice(0, 2),
    });

    expect(result.isError).toBeFalsy();
    expect(routes(fetchMock)).toEqual([
      `POST ${BASE}/ChecklistLibraries/77/ChecklistItems`,
      `POST ${BASE}/ChecklistLibraries/77/ChecklistItems`,
    ]);
    expect(parse(result).data).toBe(77);
    expect(parse(result).message).toContain('Added 2 item(s)');
  });

  test('a permission 500 on an item names the permission', async () => {
    mockFetch(errorResponse(500, PERMISSION_500));
    const result = await handler().callTool('autotask_add_checklist_library_items', { checklistLibraryId: 77, items: ITEMS });
    expect(parse(result).error).toMatch(/0 of 3 item\(s\) added.*Application-wide \(Shared\) Features/);
  });

  test('a non-integer library ID is refused before any call', async () => {
    const fetchMock = mockFetch();
    const result = await handler().callTool('autotask_add_checklist_library_items', { checklistLibraryId: '77', items: ITEMS });
    expect(result.isError).toBe(true);
    expect(parse(result).error).toMatch(/checklistLibraryId must be a positive integer/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('autotask_search_checklist_libraries', () => {
  test('a permission 500 names the security-level permission', async () => {
    mockFetch(errorResponse(500, PERMISSION_500));
    const result = await handler().callTool('autotask_search_checklist_libraries', {});
    expect(result.isError).toBe(true);
    expect(parse(result).error).toMatch(/adequate permissions.*Application-wide \(Shared\) Features/);
  });

  test('any other error passes through unchanged', async () => {
    mockFetch(errorResponse(500, { errors: ['Something went wrong'] }));
    const result = await handler().callTool('autotask_search_checklist_libraries', {});
    expect(parse(result).error).toMatch(/HTTP 500: Something went wrong$/);
  });
});
