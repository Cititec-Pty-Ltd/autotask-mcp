// autotask_search_tickets / autotask_count_tickets `title` and `text` filters.
// Each test drives callTool() against the real AutotaskService with fetch
// mocked and asserts on the query body sent: a bad filter clause can be
// silently dropped by Autotask, so the return value alone proves nothing.

jest.mock('autotask-node', () => ({
  AutotaskClient: {
    create: jest.fn().mockRejectedValue(new Error('Mock: Cannot connect to Autotask API'))
  }
}));

import { AutotaskService } from '../src/services/autotask.service';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { TOOL_DEFINITIONS } from '../src/handlers/tool.definitions';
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

const titleOrDescription = (word: string) => ({
  op: 'or',
  items: [
    { op: 'contains', field: 'title', value: word },
    { op: 'contains', field: 'description', value: word },
  ],
});

beforeEach(() => {
  _resetZoneUrlCache();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('tool definitions', () => {
  const byName = new Map(TOOL_DEFINITIONS.map(t => [t.name, t]));

  test.each(['autotask_search_tickets', 'autotask_count_tickets'])('%s takes title and text', name => {
    const props = byName.get(name)!.inputSchema.properties as Record<string, any>;
    expect(props.title.type).toBe('string');
    expect(props.text.type).toBe('string');
  });

  test('searchTerm still describes a ticket number prefix and points to title', () => {
    const props = byName.get('autotask_search_tickets')!.inputSchema.properties as Record<string, any>;
    expect(props.searchTerm.description).toMatch(/ticket number prefix/i);
    expect(props.searchTerm.description).toMatch(/title/);
  });
});

describe('autotask_search_tickets title / text', () => {
  test('title sends one case-insensitive contains clause per word on title', async () => {
    const fetchMock = mockFetch(okResponse({ items: [{ id: 1, title: 'Problems with the VPN' }] }));
    const result = await handler().callTool('autotask_search_tickets', { title: '  VPN   problems ' });

    expect(result.isError).toBeFalsy();
    expect(routes(fetchMock)[0]).toBe(`POST ${BASE}/Tickets/query`);
    expect(body(fetchMock).filter).toEqual([
      { op: 'contains', field: 'title', value: 'VPN' },
      { op: 'contains', field: 'title', value: 'problems' },
      { op: 'noteq', field: 'status', value: 5 },
    ]);
  });

  test('text sends a title-or-description group per word', async () => {
    const fetchMock = mockFetch(okResponse({ items: [] }));
    await handler().callTool('autotask_search_tickets', { text: 'vpn tunnel' });

    expect(body(fetchMock).filter).toEqual([
      titleOrDescription('vpn'),
      titleOrDescription('tunnel'),
      { op: 'noteq', field: 'status', value: 5 },
    ]);
  });

  test('combines with the other filters', async () => {
    const fetchMock = mockFetch(okResponse({ items: [] }));
    await handler().callTool('autotask_search_tickets', {
      title: 'vpn',
      text: 'tunnel',
      companyID: 0,
      assignedResourceID: 29,
      status: 1,
      queueID: 8,
      createdAfter: '2026-11-01',
    });

    expect(body(fetchMock).filter).toEqual([
      { op: 'contains', field: 'title', value: 'vpn' },
      titleOrDescription('tunnel'),
      { op: 'eq', field: 'status', value: 1 },
      { op: 'eq', field: 'queueID', value: 8 },
      { op: 'eq', field: 'assignedResourceID', value: 29 },
      { op: 'eq', field: 'companyID', value: 0 },
      { op: 'gte', field: 'createDate', value: '2026-11-01' },
    ]);
  });

  test('searchTerm is still a ticket number prefix', async () => {
    const fetchMock = mockFetch(okResponse({ items: [] }));
    await handler().callTool('autotask_search_tickets', { searchTerm: 'T20261203', title: 'vpn' });

    expect(body(fetchMock).filter).toEqual([
      { op: 'beginsWith', field: 'ticketNumber', value: 'T20261203' },
      { op: 'contains', field: 'title', value: 'vpn' },
      { op: 'noteq', field: 'status', value: 5 },
    ]);
  });

  test('a blank title adds no clause', async () => {
    const fetchMock = mockFetch(okResponse({ items: [] }));
    await handler().callTool('autotask_search_tickets', { title: '   ', status: 1 });

    expect(body(fetchMock).filter).toEqual([{ op: 'eq', field: 'status', value: 1 }]);
  });

  test('keeps the compact result shape: a long description is not returned', async () => {
    mockFetch(okResponse({
      items: [{ id: 1, ticketNumber: 'T20261203.0001', title: 'VPN problems', description: 'x'.repeat(5000) }],
    }));
    const result = await handler().callTool('autotask_search_tickets', { text: 'vpn', companyID: 0 });

    expect(result.isError).toBeFalsy();
    expect(result.content[0].text.length).toBeLessThan(1000);
    const out = parse(result);
    expect(out.summary).toMatchObject({ returned: 1, page: 1 });
    expect(out.items[0]).toMatchObject({ id: 1, ticketNumber: 'T20261203.0001', title: 'VPN problems' });
  });

  test('more than 10 words is refused before anything is sent', async () => {
    const fetchMock = mockFetch(okResponse({ items: [] }));
    const result = await handler().callTool('autotask_search_tickets', {
      text: 'one two three four five six seven eight nine ten eleven',
    });

    expect(result.isError).toBe(true);
    expect(parse(result).error).toMatch(/text has 11 words; the most is 10/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('autotask_count_tickets title / text', () => {
  test('builds the same filter as autotask_search_tickets', async () => {
    const args = { title: 'vpn', text: 'tunnel', assignedResourceID: 29 };
    const fetchMock = mockFetch(okResponse({ items: [] }), okResponse({ queryCount: 3 }));
    const h = handler();
    await h.callTool('autotask_search_tickets', args);
    const result = await h.callTool('autotask_count_tickets', args);

    expect(routes(fetchMock)[1]).toBe(`POST ${BASE}/Tickets/query/count`);
    expect(body(fetchMock, 1).filter).toEqual(body(fetchMock, 0).filter);
    expect(parse(result).data).toBe(3);
  });
});
