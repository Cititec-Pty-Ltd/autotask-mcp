// Creating products (with the duplicate check shared by autotask_check_product) and updating a
// configuration item's product, serial number or title: routes, bodies, refusals. fetch is mocked.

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

// The handler's name lookup (Companies, Resources) runs on object results; leave it out.
function entityRoutes(fetchMock: jest.SpyInstance): string[] {
  return routes(fetchMock).filter(r => !/\/(Companies|Resources)\/query$/.test(r));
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

const TEMPLATE = {
  id: 500,
  name: 'Template',
  productBillingCodeID: 40,
  chargeBillingCodeID: 41,
  productCategory: 11,
  billingType: 1,
  priceCostMethod: 1,
  periodType: null,
  isSerialized: true,
  unitPrice: 999,
};

const ARGS = { name: ' Acme  LaserJet 9 ', manufacturerName: 'ACME', manufacturerProductName: 'LaserJet 9', templateProductId: 500 };

describe('definitions', () => {
  const byName = new Map(TOOL_DEFINITIONS.map(t => [t.name, t]));

  test('check_product is read-only; create_product and update_configuration_item are idempotent writes', () => {
    expect(byName.get('autotask_check_product')?.annotations?.readOnlyHint).toBe(true);
    for (const name of ['autotask_create_product', 'autotask_update_configuration_item']) {
      expect(byName.get(name)?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
    }
    expect(TOOL_CATEGORIES.products_and_services.tools).toEqual(
      expect.arrayContaining(['autotask_check_product', 'autotask_create_product'])
    );
    expect(TOOL_CATEGORIES.configuration_items.tools).toContain('autotask_update_configuration_item');
  });
});

describe('autotask_create_product', () => {
  test('checks name and model, reads the template, then creates with its billing settings', async () => {
    const fetchMock = mockFetch(
      okResponse({ items: [] }),
      okResponse({ items: [] }),
      okResponse({ item: TEMPLATE }),
      okResponse({ itemId: 901 }),
    );
    const result = await handler().callTool('autotask_create_product', ARGS);

    expect(result.isError).toBeFalsy();
    expect(entityRoutes(fetchMock)).toEqual([
      `POST ${BASE}/Products/query`,
      `POST ${BASE}/Products/query`,
      `GET ${BASE}/Products/500`,
      `POST ${BASE}/Products`,
    ]);
    expect(body(fetchMock, 0).filter).toEqual([{ op: 'contains', field: 'name', value: 'LaserJet' }]);
    expect(body(fetchMock, 1).filter).toEqual([{ op: 'contains', field: 'manufacturerProductName', value: 'LaserJet' }]);
    expect(body(fetchMock, 3)).toEqual({
      name: 'Acme LaserJet 9',
      manufacturerName: 'ACME',
      manufacturerProductName: 'LaserJet 9',
      isActive: true,
      isSerialized: true,
      productBillingCodeID: 40,
      chargeBillingCodeID: 41,
      productCategory: 11,
      billingType: 1,
      priceCostMethod: 1,
    });
    expect(parse(result).data).toMatchObject({ created: true, product: { id: 901, name: 'Acme LaserJet 9' } });
  });

  test('an explicit productBillingCodeID needs no template', async () => {
    const fetchMock = mockFetch(okResponse({ items: [] }), okResponse({ items: [] }), okResponse({ itemId: 7 }));
    const { templateProductId: _t, ...rest } = ARGS;
    await handler().callTool('autotask_create_product', { ...rest, productBillingCodeID: 12, description: 'Printer' });
    expect(entityRoutes(fetchMock)[2]).toBe(`POST ${BASE}/Products`);
    expect(body(fetchMock, 2)).toEqual({
      name: 'Acme LaserJet 9', manufacturerName: 'ACME', manufacturerProductName: 'LaserJet 9',
      isActive: true, isSerialized: false, productBillingCodeID: 12, description: 'Printer',
    });
  });

  test('an existing product with the same model (any case, even inactive) is returned and nothing is created', async () => {
    const fetchMock = mockFetch(
      okResponse({ items: [] }),
      okResponse({ items: [{ id: 33, name: 'Old name', manufacturerName: 'acme', manufacturerProductName: 'laserjet  9', isActive: false }] }),
      okResponse({ item: TEMPLATE }),
    );
    const result = await handler().callTool('autotask_create_product', ARGS);

    expect(result.isError).toBeFalsy();
    expect(routes(fetchMock).filter(r => r === `POST ${BASE}/Products`)).toEqual([]);
    const out = parse(result);
    expect(out.data).toEqual({ created: false, existing: [expect.objectContaining({ id: 33, isActive: false })] });
    expect(out.message).toMatch(/No create needed.*use productID 33/);
  });

  test('a product with a similar but different model or name is not a duplicate', async () => {
    const fetchMock = mockFetch(
      okResponse({ items: [{ id: 35, name: 'Acme LaserJet 90', manufacturerName: 'ACME', manufacturerProductName: 'LaserJet 90' }] }),
      okResponse({ items: [{ id: 36, name: 'Other', manufacturerName: 'Other', manufacturerProductName: 'LaserJet 9' }] }),
      okResponse({ item: TEMPLATE }),
      okResponse({ itemId: 902 }),
    );
    const out = parse(await handler().callTool('autotask_create_product', ARGS));
    expect(out.data.created).toBe(true);
    expect(entityRoutes(fetchMock)).toContain(`POST ${BASE}/Products`);
  });

  test('a product with the same name but another model also counts as existing', async () => {
    mockFetch(
      okResponse({ items: [{ id: 34, name: 'acme laserjet 9', manufacturerName: 'Other', manufacturerProductName: 'X' }] }),
      okResponse({ items: [] }),
      okResponse({ item: TEMPLATE }),
    );
    const out = parse(await handler().callTool('autotask_create_product', ARGS));
    expect(out.data.created).toBe(false);
    expect(out.data.existing[0].id).toBe(34);
  });

  test.each([
    [{ ...ARGS, name: '  ' }, /name is required/],
    [{ ...ARGS, manufacturerName: undefined }, /manufacturerName is required/],
    [{ name: 'a', manufacturerName: 'b', manufacturerProductName: 'c' }, /Give templateProductId/],
    [{ ...ARGS, templateProductId: 1.5 }, /templateProductId must be a positive integer/],
  ])('bad arguments are refused before any call (%#)', async (args, message) => {
    const fetchMock = mockFetch();
    const result = await handler().callTool('autotask_create_product', args as any);
    expect(result.isError).toBe(true);
    expect(parse(result).error).toMatch(message);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('a missing template stops it before the create', async () => {
    const fetchMock = mockFetch(okResponse({ items: [] }), okResponse({ items: [] }), errorResponse(404, { errors: ['not found'] }));
    const result = await handler().callTool('autotask_create_product', ARGS);
    expect(result.isError).toBe(true);
    expect(parse(result).error).toMatch(/Nothing was created.*templateProductId 500 was not found/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('autotask_check_product', () => {
  test('reports canCreate and what it would send, without creating', async () => {
    const fetchMock = mockFetch(okResponse({ items: [] }), okResponse({ items: [] }), okResponse({ item: TEMPLATE }));
    const out = parse(await handler().callTool('autotask_check_product', ARGS));
    expect(out.data).toMatchObject({ canCreate: true, problems: [], existing: [], wouldSend: { productBillingCodeID: 40 } });
    expect(routes(fetchMock).filter(r => r === `POST ${BASE}/Products`)).toEqual([]);
  });

  test('an existing product gives canCreate false', async () => {
    mockFetch(okResponse({ items: [{ id: 34, name: 'Acme LaserJet 9' }] }), okResponse({ items: [] }), okResponse({ item: TEMPLATE }));
    const out = parse(await handler().callTool('autotask_check_product', ARGS));
    expect(out.data.canCreate).toBe(false);
    expect(out.data.problems[0]).toMatch(/use productID 34/);
  });

  test('bad arguments give canCreate false without any call', async () => {
    const fetchMock = mockFetch();
    const out = parse(await handler().callTool('autotask_check_product', { name: 'x' }));
    expect(out.data.canCreate).toBe(false);
    expect(entityRoutes(fetchMock)).toEqual([]);
  });
});

describe('autotask_update_configuration_item', () => {
  const CI = { id: 61, referenceTitle: 'Printer', productID: 500, serialNumber: 'ABC' };

  test('checks the item and the product, then sends only the fields that change', async () => {
    const fetchMock = mockFetch(
      okResponse({ item: CI }),
      okResponse({ item: { id: 901, isActive: true } }),
      okResponse({ itemId: 61 }),
    );
    const result = await handler().callTool('autotask_update_configuration_item', { id: 61, productID: 901, serialNumber: 'ABC' });

    expect(result.isError).toBeFalsy();
    expect(entityRoutes(fetchMock)).toEqual([
      `GET ${BASE}/ConfigurationItems/61`,
      `GET ${BASE}/Products/901`,
      `PATCH ${BASE}/ConfigurationItems`,
    ]);
    expect(body(fetchMock, 2)).toEqual({ id: 61, productID: 901 });
    // No PUT fallback: a PUT with only these fields would clear the rest of the item.
    expect(fetchMock.mock.calls.some((c: any[]) => (c[1] as RequestInit).method === 'PUT')).toBe(false);
    expect(parse(result).data).toEqual({ id: 61, updated: true, changes: { productID: { from: 500, to: 901 } } });
  });

  test('no change needed sends nothing', async () => {
    const fetchMock = mockFetch(okResponse({ item: CI }));
    const out = parse(await handler().callTool('autotask_update_configuration_item', { id: 61, referenceTitle: ' Printer ' }));
    expect(out.data.updated).toBe(false);
    expect(entityRoutes(fetchMock)).toEqual([`GET ${BASE}/ConfigurationItems/61`]);
  });

  test('a 404 on PATCH is not retried as a PUT', async () => {
    const fetchMock = mockFetch(
      okResponse({ item: CI }),
      okResponse({ item: { id: 901, isActive: true } }),
      errorResponse(404, { errors: ['not found'] }),
      okResponse({ items: [] }),
      okResponse({ items: [] }),
    );
    const result = await handler().callTool('autotask_update_configuration_item', { id: 61, productID: 901 });
    expect(result.isError).toBe(true);
    expect(entityRoutes(fetchMock).filter(r => r.startsWith('PUT'))).toEqual([]);
  });

  test('an inactive product is refused before the update', async () => {
    const fetchMock = mockFetch(okResponse({ item: CI }), okResponse({ item: { id: 902, isActive: false } }));
    const result = await handler().callTool('autotask_update_configuration_item', { id: 61, productID: 902 });
    expect(result.isError).toBe(true);
    expect(parse(result).error).toMatch(/inactive. Nothing was changed/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test.each([
    [{ id: 61 }, /Give at least one/],
    [{ productID: 5 }, /id must be a positive integer/],
    [{ id: 61, productID: 0 }, /productID must be a positive integer/],
    [{ id: 61, serialNumber: '' }, /serialNumber must be a non-empty string/],
  ])('bad arguments are refused before any call (%#)', async (args, message) => {
    const fetchMock = mockFetch();
    const result = await handler().callTool('autotask_update_configuration_item', args as any);
    expect(result.isError).toBe(true);
    expect(parse(result).error).toMatch(message);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
