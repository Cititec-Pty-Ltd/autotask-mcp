// autotask_find_ticket_reference: tickets, notes and time entries searched for a
// reference number. The service's queryEntity is mocked per entity.

import { AutotaskService } from '../src/services/autotask.service';
import { AutotaskRateLimitError } from '../src/services/autotask-http';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { TOOL_DEFINITIONS, TOOL_CATEGORIES } from '../src/handlers/tool.definitions';
import {
  extractAround, findTicketReference, parseReference, parseSince,
  FIND_REFERENCE_TOOL_NAME, MAX_MATCHES_PER_TICKET, MAX_TICKETS, ROWS_PER_SOURCE,
} from '../src/handlers/ticket-reference';
import { Logger } from '../src/utils/logger';

const REF = '5012345678';
const NOW = new Date('2026-06-30T00:00:00.000Z');

const VENDOR_TICKET = {
  id: 20, ticketNumber: 'T20260620.0002', title: `Case ${REF} quotation`, description: 'Quote attached', status: 1,
  companyID: 7, assignedResourceID: 3, createDate: '2026-06-20T00:00:00Z',
};
const CUSTOMER_TICKET = {
  id: 10, ticketNumber: 'T20260610.0001', title: 'Keyboard fault', status: 5, companyID: 8, createDate: '2026-06-10T00:00:00Z',
};
const COMPANIES = [
  { id: 7, companyName: 'Vendor Co', companyType: 7 },
  { id: 8, companyName: 'Customer Co', companyType: 1 },
];
const RESOURCES = [{ id: 3, firstName: 'Tech', lastName: 'One' }];
const TIME = { id: 90, ticketID: 10, dateWorked: '2026-06-11T00:00:00Z', summaryNotes: `Case number: ${REF}`, internalNotes: null };

type Rows = any[] | Error;
function deps(rows: { Tickets?: Rows; TicketNotes?: Rows; TimeEntries?: Rows; Companies?: Rows; Resources?: Rows; byId?: Rows }) {
  const queryEntity = jest.fn(async (entity: string, filter: any[]) => {
    const key = entity === 'Tickets' && filter[0].op === 'in' ? 'byId' : entity;
    const value = (rows as Record<string, Rows | undefined>)[key] ?? [];
    if (value instanceof Error) throw value;
    return value;
  });
  return {
    queryEntity,
    statusLabel: async (id: number) => (id === 5 ? 'Complete' : 'New'),
    now: () => NOW,
  };
}

describe('definition', () => {
  test('is read-only, titled and in the tickets category', () => {
    const tool = TOOL_DEFINITIONS.find((t) => t.name === FIND_REFERENCE_TOOL_NAME);
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, title: expect.any(String) });
    expect(TOOL_CATEGORIES.tickets.tools).toContain(FIND_REFERENCE_TOOL_NAME);
  });
});

describe('arguments', () => {
  test.each([undefined, '', '12', 'keyboard', 'x'.repeat(100) + '1', { a: 1 }])('refuses reference %j', (value) => {
    expect(() => parseReference(value)).toThrow(/reference must be/);
  });

  test('trims text and accepts a number', () => {
    expect(parseReference(`  ${REF} `)).toBe(REF);
    expect(parseReference(5012345678)).toBe(REF);
  });

  test('since defaults to a year back and must be a date', () => {
    expect(parseSince(undefined, NOW)).toBe('2025-06-30T00:00:00.000Z');
    expect(parseSince('2026-01-01', NOW)).toBe('2026-01-01T00:00:00.000Z');
    expect(() => parseSince('last week', NOW)).toThrow(/ISO format/);
    expect(() => parseSince('2026-99-99', NOW)).toThrow(/ISO format/);
  });
});

describe('extractAround', () => {
  test('returns one line around the reference, marking cut text', () => {
    const text = `${'a'.repeat(200)}\r\nCase ${REF}\r\n${'b'.repeat(200)}`;
    const out = extractAround(text, REF)!;
    expect(out).toMatch(/^\.\.\.a+ Case 5012345678 b+\.\.\.$/);
    expect(out.length).toBeLessThan(200);
    expect(extractAround('serial ab12cd', 'AB12CD')).toBe('serial ab12cd');
    expect(extractAround(null, REF)).toBeNull();
    expect(extractAround('nothing here', REF)).toBeNull();
  });
});

describe('findTicketReference', () => {
  test('finds a customer ticket through its time entry and lists it before the vendor ticket', async () => {
    const d = deps({ Tickets: [VENDOR_TICKET], TimeEntries: [TIME], byId: [CUSTOMER_TICKET], Companies: COMPANIES, Resources: RESOURCES });
    const { result, message } = await findTicketReference({ reference: REF }, d);
    expect(message).toBe(`2 tickets mention "${REF}" (since 2025-06-30)`);
    expect(result.warnings).toBeUndefined();
    expect(result.tickets).toEqual([
      expect.objectContaining({
        ticketID: 10, ticketNumber: 'T20260610.0001', status: 'Complete', company: 'Customer Co', isCustomer: true,
        foundIn: [{ in: 'time entry', date: TIME.dateWorked, extract: `Case number: ${REF}` }],
      }),
      expect.objectContaining({ ticketID: 20, company: 'Vendor Co', isCustomer: false, assignedTo: 'Tech One' }),
    ]);
  });

  test('searches all three places in every status, from the since date', async () => {
    const d = deps({});
    const { result, message } = await findTicketReference({ reference: REF, since: '2026-02-01' }, d);
    expect(result.count).toBe(0);
    expect(message).toMatch(/^No ticket, note or time entry since 2026-02-01 mentions/);
    expect(d.queryEntity).toHaveBeenCalledTimes(3);
    const byEntity = new Map(d.queryEntity.mock.calls.map((c) => [c[0], c[1]]));
    expect(byEntity.get('Tickets')).toEqual([
      { op: 'gte', field: 'createDate', value: '2026-02-01T00:00:00.000Z' },
      { op: 'or', items: ['title', 'description', 'resolution', 'purchaseOrderNumber', 'externalID']
        .map((field) => ({ op: 'contains', field, value: REF })) },
    ]);
    expect(byEntity.get('TicketNotes')![0].field).toBe('createDateTime');
    expect(byEntity.get('TimeEntries')).toContainEqual({ op: 'exist', field: 'ticketID' });
  });

  test('says when one place could not be searched, even with no matches', async () => {
    const { result, message } = await findTicketReference({ reference: REF }, deps({ TicketNotes: new Error('HTTP 500') }));
    expect(result.warnings).toEqual([expect.stringContaining('ticket notes could not be searched')]);
    expect(message).toContain('ticket notes could not be searched');
  });

  test('a rate limit or a complete failure is an error, not an empty result', async () => {
    const limited = Object.assign(Object.create(AutotaskRateLimitError.prototype), { message: 'slow down' });
    await expect(findTicketReference({ reference: REF }, deps({ TimeEntries: limited }))).rejects.toBe(limited);
    const down = new Error('down');
    await expect(findTicketReference({ reference: REF }, deps({ Tickets: down, TicketNotes: down, TimeEntries: down })))
      .rejects.toBe(down);
  });

  test('still lists tickets when details, companies or names cannot be read', async () => {
    const d = {
      ...deps({ Tickets: [VENDOR_TICKET], TimeEntries: [TIME], byId: new Error('x'), Companies: new Error('x'), Resources: new Error('x') }),
      statusLabel: async () => { throw new Error('x'); },
    };
    const { result } = await findTicketReference({ reference: REF }, d);
    expect(result.warnings).toHaveLength(2);
    expect(result.tickets).toEqual([
      expect.objectContaining({ ticketID: 20, status: 1, assignedTo: 3 }),
      { ticketID: 10, foundIn: [expect.objectContaining({ in: 'time entry' })] },
    ]);
  });

  test('a rate limit during name lookups keeps the tickets, stops the lookups and says how long to wait', async () => {
    const limited = Object.assign(Object.create(AutotaskRateLimitError.prototype), { message: 'slow down', retryAfterSeconds: 42 });
    const d = {
      ...deps({ Tickets: [VENDOR_TICKET, { ...VENDOR_TICKET, id: 21 }], Companies: COMPANIES, Resources: RESOURCES }),
      statusLabel: jest.fn(async () => { throw limited; }),
    };
    const { result, message } = await findTicketReference({ reference: REF }, d);
    expect(result.count).toBe(2);
    expect((result.tickets as any[])[0]).toMatchObject({ ticketID: 21, status: 1, assignedTo: 'Tech One' });
    expect(d.statusLabel).toHaveBeenCalledTimes(1);
    expect(result.warnings).toEqual([expect.stringContaining('at least 42 seconds')]);
    expect(message).toContain('at least 42 seconds');
  });

  test('a rate limit reading assignees is reported too, and no status is looked up after it', async () => {
    const limited = Object.assign(Object.create(AutotaskRateLimitError.prototype), { message: 'slow down', retryAfterSeconds: 42 });
    const d = { ...deps({ Tickets: [VENDOR_TICKET], Companies: COMPANIES, Resources: limited }), statusLabel: jest.fn(async () => 'New') };
    const { result } = await findTicketReference({ reference: REF }, d);
    expect((result.tickets as any[])[0]).toMatchObject({ ticketID: 20, status: 1, assignedTo: 3 });
    expect(d.statusLabel).not.toHaveBeenCalled();
    expect(result.warnings).toEqual([expect.stringContaining('at least 42 seconds')]);
  });

  test('limits tickets and matches per ticket, and says so', async () => {
    const many = Array.from({ length: ROWS_PER_SOURCE }, (_, i) => ({ ...VENDOR_TICKET, id: 1000 + i }));
    const notes = Array.from({ length: MAX_MATCHES_PER_TICKET + 2 }, (_, i) => ({
      id: i, ticketID: 1000 + ROWS_PER_SOURCE - 1, createDateTime: '2026-06-01T00:00:00Z', title: 'Update', description: REF,
    }));
    const { result } = await findTicketReference({ reference: REF }, deps({ Tickets: many, TicketNotes: notes, Companies: COMPANIES }));
    const tickets = result.tickets as any[];
    expect(tickets).toHaveLength(MAX_TICKETS);
    expect(result.count).toBe(ROWS_PER_SOURCE);
    expect(tickets[0].foundIn).toHaveLength(MAX_MATCHES_PER_TICKET);
    expect(tickets[0].moreMatches).toBe(3);
    expect(result.warnings).toEqual([
      expect.stringContaining(`first ${ROWS_PER_SOURCE} matching tickets`),
      expect.stringContaining(`${ROWS_PER_SOURCE} tickets mention this`),
    ]);
  });
});

describe('through callTool', () => {
  test('answers with the message and tickets, and refuses ordinary words', async () => {
    const logger = new Logger('error');
    const service = new AutotaskService({
      name: 't', version: '0', autotask: { username: 'u@example.com', secret: 's', integrationCode: 'i' },
    }, logger);
    jest.spyOn(service, 'queryEntity').mockResolvedValue([]);
    const handler = new AutotaskToolHandler(service, logger);
    const ok = await handler.callTool(FIND_REFERENCE_TOOL_NAME, { reference: REF });
    expect(ok.isError).toBeFalsy();
    expect(JSON.parse((ok.content[0] as any).text)).toMatchObject({ data: { reference: REF, count: 0, tickets: [] } });
    expect((await handler.callTool(FIND_REFERENCE_TOOL_NAME, { reference: 'keyboard' })).isError).toBe(true);
    jest.restoreAllMocks();
  });
});
