// Generic entity reads: autotask_list_entities, autotask_query_entity,
// autotask_count_entities, autotask_get_entity, and get_field_info with
// includeEntityInfo. Each test drives callTool() with fetch mocked and checks
// the route and body actually sent.

import { AutotaskService } from '../src/services/autotask.service';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { TOOL_DEFINITIONS, TOOL_CATEGORIES } from '../src/handlers/tool.definitions';
import { validateFilter, resolveEntity, QUERY_MAX } from '../src/handlers/generic-entity';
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

const NAMES = ['autotask_list_entities', 'autotask_query_entity', 'autotask_count_entities', 'autotask_get_entity'];

describe('tool definitions', () => {
  const byName = new Map(TOOL_DEFINITIONS.map(t => [t.name, t]));

  test.each(NAMES)('%s is read-only, titled and categorised', name => {
    const t = byName.get(name);
    expect(t?.annotations?.readOnlyHint).toBe(true);
    expect(t?.annotations?.title).toBeTruthy();
    expect(TOOL_CATEGORIES.generic_entities.tools).toContain(name);
  });

  test('there is no generic write tool', () => {
    expect([...byName.keys()].filter(n => /_(create|update|delete)_entit(y|ies)$/.test(n))).toEqual([]);
  });
});

describe('resolveEntity and validateFilter', () => {
  test('entity names match in any casing; unknown ones are refused with suggestions', () => {
    expect(resolveEntity('contractserviceunits')).toBe('ContractServiceUnits');
    expect(() => resolveEntity('Contract')).toThrow(/Did you mean: .*Contracts/);
    expect(() => resolveEntity('../Tickets')).toThrow(/Unknown entity/);
    expect(() => resolveEntity('Version')).toThrow(/Unknown entity/);
  });

  test('ops are spelled as Autotask expects; groups nest once; UDF flag passes through', () => {
    expect(validateFilter([
      { op: 'BEGINSWITH', field: 'title', value: 'x' },
      { op: 'or', items: [{ op: 'in', field: 'status', value: [1, 5] }, { op: 'notexist', field: 'dueDateTime' }] },
    ])).toEqual([
      { op: 'beginsWith', field: 'title', value: 'x' },
      { op: 'or', items: [{ op: 'in', field: 'status', value: [1, 5] }, { op: 'notExist', field: 'dueDateTime' }] },
    ]);
    expect(validateFilter([{ op: 'eq', field: 'Contract Ref', value: 'A1', udf: true }]))
      .toEqual([{ op: 'eq', field: 'Contract Ref', value: 'A1', udf: true }]);
  });

  test.each([
    [{ op: 'like', field: 'x', value: 1 }, /op must be one of/],
    [{ op: 'eq', field: 'x' }, /needs a plain value/],
    [{ op: 'eq', field: 'x', value: { a: 1 } }, /needs a plain value/],
    [{ op: 'in', field: 'x', value: 3 }, /list of 1 to/],
    [{ op: 'eq', field: '', value: 1 }, /field must be/],
    [{ op: 'or', items: [{ op: 'and', items: [{ op: 'or', items: [{ op: 'eq', field: 'a', value: 1 }] }] }] }, /nest only one level/],
    [{ op: 'and', items: [] }, /non-empty items/],
  ])('refuses %j', (cond, msg) => {
    expect(() => validateFilter([cond])).toThrow(msg as RegExp);
  });

  test('refuses more than 25 conditions', () => {
    const many = Array.from({ length: 26 }, (_, i) => ({ op: 'eq', field: 'id', value: i }));
    expect(() => validateFilter(many)).toThrow(/at most 25/);
  });
});

describe('autotask_list_entities', () => {
  test('lists entity names without calling Autotask, optionally filtered', async () => {
    const fetchMock = jest.spyOn(global, 'fetch' as any);
    const h = handler();
    expect(parse(await h.callTool('autotask_list_entities', {})).data.entities).toContain('Tickets');
    expect(parse(await h.callTool('autotask_list_entities', { search: 'serviceunit' })).data.entities)
      .toEqual(['ContractServiceUnits']);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('autotask_query_entity', () => {
  test('POSTs the checked filter to /{Entity}/query, adds id to includeFields, sorts by id', async () => {
    const fetchMock = mockFetch(okResponse({ items: [{ id: 9, name: 'b' }, { id: 3, name: 'a' }], pageDetails: {} }));
    const result = await handler().callTool('autotask_query_entity', {
      entity: 'contractserviceunits',
      filter: [{ op: 'gte', field: 'startDate', value: '2026-01-01' }],
      includeFields: ['name'],
      maxRecords: 10,
    });
    expect(result.isError).toBeFalsy();
    expect(routes(fetchMock)).toEqual([`POST ${BASE}/ContractServiceUnits/query`]);
    expect(body(fetchMock)).toEqual({
      filter: [{ op: 'gte', field: 'startDate', value: '2026-01-01' }],
      MaxRecords: 10,
      IncludeFields: ['id', 'name'],
    });
    const data = parse(result).data;
    expect(data.items.map((r: any) => r.id)).toEqual([3, 9]);
    expect(data.count).toBe(2);
    expect(data.nextAfterId).toBeUndefined();
  });

  test('with no filter it asks for every row; a full page gives nextAfterId, and afterId continues', async () => {
    const fetchMock = mockFetch(
      okResponse({ items: [{ id: 1 }, { id: 2 }] }),
      okResponse({ items: [{ id: 4 }] })
    );
    const h = handler();
    const first = parse(await h.callTool('autotask_query_entity', { entity: 'Skills', maxRecords: 2 })).data;
    expect(body(fetchMock, 0).filter).toEqual([{ op: 'gte', field: 'id', value: 0 }]);
    expect(first.nextAfterId).toBe(2);

    const next = parse(await h.callTool('autotask_query_entity', { entity: 'Skills', maxRecords: 2, afterId: first.nextAfterId })).data;
    expect(body(fetchMock, 1).filter).toEqual([{ op: 'gt', field: 'id', value: 2 }]);
    expect(next.items).toEqual([{ id: 4 }]);
    expect(next.nextAfterId).toBeUndefined();
  });

  test('refuses an unknown entity, a bad filter, too many rows or bad includeFields before calling Autotask', async () => {
    const fetchMock = jest.spyOn(global, 'fetch' as any);
    const h = handler();
    for (const args of [
      { entity: 'Nope' },
      { entity: 'Tickets', filter: [{ op: 'like', field: 'title', value: 'x' }] },
      { entity: 'Tickets', maxRecords: QUERY_MAX + 1 },
      { entity: 'Tickets', includeFields: 'title' },
    ]) {
      expect((await h.callTool('autotask_query_entity', args)).isError).toBe(true);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('autotask_count_entities', () => {
  test('POSTs to /{Entity}/query/count and returns the count, zero included', async () => {
    const fetchMock = mockFetch(okResponse({ queryCount: 0 }));
    const result = await handler().callTool('autotask_count_entities', {
      entity: 'Opportunities',
      filter: [{ op: 'eq', field: 'status', value: 1 }],
    });
    expect(result.isError).toBeFalsy();
    expect(routes(fetchMock)).toEqual([`POST ${BASE}/Opportunities/query/count`]);
    expect(body(fetchMock)).toEqual({ filter: [{ op: 'eq', field: 'status', value: 1 }] });
    expect(parse(result).data).toEqual({ entity: 'Opportunities', count: 0 });
  });
});

describe('autotask_get_entity', () => {
  test('GETs /{Entity}/{id}', async () => {
    const fetchMock = mockFetch(okResponse({ item: { id: 42, name: 'x' } }));
    const result = await handler().callTool('autotask_get_entity', { entity: 'Skills', id: 42 });
    expect(routes(fetchMock)).toEqual([`GET ${BASE}/Skills/42`]);
    expect(parse(result).data).toEqual({ entity: 'Skills', found: true, item: { id: 42, name: 'x' } });
  });

  test('a 404 says not found', async () => {
    mockFetch(errorResponse(404, { errors: ['not found'] }));
    const result = await handler().callTool('autotask_get_entity', { entity: 'Skills', id: 7 });
    expect(result.isError).toBeFalsy();
    expect(parse(result).data).toEqual({ entity: 'Skills', id: 7, found: false });
  });
});

describe('autotask_get_field_info includeEntityInfo', () => {
  test('adds entity information and user-defined fields', async () => {
    const fetchMock = mockFetch(
      okResponse({ fields: [{ name: 'id', dataType: 'long', isQueryable: true }] }),
      okResponse({ info: { canQuery: true, canCreate: false, hasUserDefinedFields: true } }),
      okResponse({ fields: [{ name: 'Contract Ref', dataType: 'string' }] })
    );
    const result = await handler().callTool('autotask_get_field_info', { entityType: 'Contracts', includeEntityInfo: true });
    expect(result.isError).toBeFalsy();
    expect(routes(fetchMock).sort()).toEqual([
      `GET ${BASE}/Contracts/entityInformation`,
      `GET ${BASE}/Contracts/entityInformation/fields`,
      `GET ${BASE}/Contracts/entityInformation/userDefinedFields`,
    ]);
    const data = parse(result).data;
    expect(data.entityInformation).toEqual({ canQuery: true, canCreate: false, hasUserDefinedFields: true });
    expect(data.fields[0].name).toBe('id');
    expect(data.userDefinedFields).toEqual([
      { name: 'Contract Ref', dataType: 'string', isRequired: false, isPickList: false, picklistValueCount: 0 },
    ]);
  });
});
