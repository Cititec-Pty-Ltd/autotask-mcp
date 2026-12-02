// Ticket card content: workflow-rule and other system notes are left out, the
// newest notes come first, and the card (and the model-facing text) carries the
// description, contact, resolution, contract and the ticket's time entries.

jest.mock('autotask-node', () => ({
  AutotaskClient: {
    create: jest.fn().mockRejectedValue(new Error('Mock: Cannot connect to Autotask API')),
  },
}));

import {
  buildTicketCard,
  fetchRecentTicketNotes,
  fetchTicketTimeEntries,
  isSystemNote,
} from '../src/handlers/card.builder';
import { formatTicketDetailsText } from '../src/handlers/tool.handler';
import { Logger } from '../src/utils/logger';

const logger = new Logger('error');

const NOTES = [
  { id: 1, noteType: 3, title: 'Note to users', description: 'Email received', createDateTime: '2026-11-12T06:01:23Z', creatorResourceID: 10 },
  { id: 2, noteType: 13, title: 'Workflow Rule "New ticket" fired.', description: 'When a ticket is created...', createDateTime: '2026-11-12T06:01:39Z', creatorResourceID: 4 },
  { id: 3, noteType: 92, title: 'Forwarded Ticket', description: 'Forwarded From: Triage', createDateTime: '2026-11-12T22:28:53Z', creatorResourceID: 11 },
  { id: 4, noteType: 3, title: 'Customer reply', description: 'Any update on this please.', createDateTime: '2026-11-19T22:23:05Z', createdByContactID: 77 },
  { id: 5, noteType: 2, title: 'Notification sent via Workflow Rule "Waiting Customer"', description: 'The ticket is waiting for your response.', createDateTime: '2026-11-27T03:23:12Z', creatorResourceID: 4 },
  { id: 6, noteType: 1, title: 'Triage', description: 'Checked the account.', createDateTime: '2026-11-23T03:22:55Z', creatorResourceID: 12 },
  { id: 7, noteType: 91, title: 'Workflow rule action', description: 'Set status', createDateTime: '2026-12-02T09:11:50Z', creatorResourceID: 4 },
];

const NAMES: Record<number, string> = { 10: 'Mail Agent', 11: 'Sam Lee', 12: 'Dana Ruiz' };
const resolveName = jest.fn(async (id: number) => NAMES[id] ?? null);

const TIME = [
  { id: 101, resourceID: 12, dateWorked: '2026-11-23T00:00:00Z', hoursWorked: 0.0833, summaryNotes: 'Asked for screenshots.' },
  { id: 102, resourceID: 12, dateWorked: '2026-12-02T00:00:00Z', hoursWorked: 0.25, summaryNotes: '  Account checked and working.  ' },
];

describe('isSystemNote', () => {
  test.each([13, 15, 16, 91, 92, 93, 94, 95])('noteType %i is a system note', (noteType) => {
    expect(isSystemNote({ noteType, title: 'x' })).toBe(true);
  });
  test.each([1, 2, 3, 18, 101])('noteType %i with an ordinary title is not', (noteType) => {
    expect(isSystemNote({ noteType, title: 'Triage' })).toBe(false);
  });
  test('workflow-rule titles are system notes whatever their type', () => {
    expect(isSystemNote({ noteType: 2, title: 'Notification sent via Workflow Rule "X"' })).toBe(true);
    expect(isSystemNote({ noteType: 3, title: ' Workflow Rule "SLA" fired.' })).toBe(true);
    expect(isSystemNote({ noteType: 3, title: 'Workflow rule review with the client' })).toBe(false);
  });
});

describe('fetchRecentTicketNotes', () => {
  test('leaves out system notes, newest first, with dates and authors', async () => {
    const service = { searchTicketNotes: jest.fn(async () => NOTES) };
    const result = await fetchRecentTicketNotes(48217, service as never, logger, resolveName);

    expect(service.searchTicketNotes).toHaveBeenCalledWith(48217, { pageSize: 500 });
    expect(result.hidden).toBe(4);
    expect(result.partial).toBeUndefined();
    expect(result.notes).toEqual([
      { title: 'Triage', description: 'Checked the account.', createdAt: '2026-11-23T03:22:55Z', author: 'Dana Ruiz' },
      { title: 'Customer reply', description: 'Any update on this please.', createdAt: '2026-11-19T22:23:05Z', author: 'Contact' },
      { title: 'Note to users', description: 'Email received', createdAt: '2026-11-12T06:01:23Z', author: 'Mail Agent' },
    ]);
  });

  test('keeps at most 5 notes', async () => {
    const many = Array.from({ length: 9 }, (_, i) => ({
      id: i + 1, noteType: 1, description: `n${i + 1}`, createDateTime: `2026-11-0${i + 1}T00:00:00Z`,
    }));
    const service = { searchTicketNotes: jest.fn(async () => many) };
    const result = await fetchRecentTicketNotes(1, service as never, logger);
    expect(result.notes.map((n) => n.description)).toEqual(['n9', 'n8', 'n7', 'n6', 'n5']);
    expect(result.hidden).toBeUndefined();
  });

  test('flags a ticket with more notes than were read', async () => {
    const full = Array.from({ length: 500 }, (_, i) => ({ id: i + 1, noteType: 1, description: 'x' }));
    const service = { searchTicketNotes: jest.fn(async () => full) };
    expect((await fetchRecentTicketNotes(1, service as never, logger)).partial).toBe(true);
  });

  test('a failing name lookup leaves the author out', async () => {
    const service = { searchTicketNotes: jest.fn(async () => [NOTES[5]]) };
    const failing = jest.fn(async () => { throw new Error('mapping down'); });
    const result = await fetchRecentTicketNotes(1, service as never, logger, failing);
    expect(result.notes[0]).not.toHaveProperty('author');
  });
});

describe('fetchTicketTimeEntries', () => {
  test('newest first, with names, total hours and count', async () => {
    const service = { searchTimeEntries: jest.fn(async () => TIME) };
    const result = await fetchTicketTimeEntries(48217, service as never, logger, resolveName);

    expect(service.searchTimeEntries).toHaveBeenCalledWith({ ticketId: 48217, pageSize: 500 });
    expect(result).toEqual({
      count: 2,
      totalHours: 0.33,
      entries: [
        { dateWorked: '2026-12-02T00:00:00Z', resource: 'Dana Ruiz', hoursWorked: 0.25, summary: 'Account checked and working.' },
        { dateWorked: '2026-11-23T00:00:00Z', resource: 'Dana Ruiz', hoursWorked: 0.0833, summary: 'Asked for screenshots.' },
      ],
    });
  });

  test('500 or more entries are flagged partial (count and hours are lower bounds)', async () => {
    const full = Array.from({ length: 500 }, (_, i) => ({ id: i + 1, hoursWorked: 1, dateWorked: '2026-11-01T00:00:00Z', summaryNotes: 'x' }));
    const service = { searchTimeEntries: jest.fn(async () => full) };
    const result = await fetchTicketTimeEntries(1, service as never, logger);
    expect(result).toMatchObject({ count: 500, totalHours: 500, partial: true });
    expect((await fetchTicketTimeEntries(1, { searchTimeEntries: jest.fn(async () => TIME) } as never, logger)).partial)
      .toBeUndefined();
  });

  test('a failed lookup is unavailable, not none', async () => {
    const service = { searchTimeEntries: jest.fn(async () => { throw Object.assign(new Error('boom'), { status: 503 }); }) };
    const result = await fetchTicketTimeEntries(1, service as never, logger);
    expect(result.unavailable).toBeDefined();
    expect(result.entries).toEqual([]);
  });
});

describe('buildTicketCard content', () => {
  const picklists = { getPicklistValues: jest.fn(async () => []) };
  const ticket = {
    id: 48217,
    ticketNumber: 'T20261112.0001',
    title: 'Cannot sign in',
    description: '  Could you please assist. I cannot sign in.  ',
    resolution: 'Account unlocked.',
    completedDate: '2026-12-02T09:11:31Z',
    contact: { id: 5, name: 'Pat Example' },
    contract: { id: 9, name: 'Managed Services' },
    estimatedHours: 1,
  };

  test('carries description, contact, resolution, contract, time entries and hidden notes', async () => {
    const service = {
      searchTicketNotes: jest.fn(async () => NOTES),
      searchTimeEntries: jest.fn(async () => TIME),
    };
    const card = await buildTicketCard(ticket, picklists as never, service as never, logger, undefined, undefined, resolveName);
    expect(card).toMatchObject({
      description: 'Could you please assist. I cannot sign in.',
      resolution: 'Account unlocked.',
      completedDate: '2026-12-02T09:11:31Z',
      contact: 'Pat Example',
      contract: 'Managed Services',
      hoursWorked: 0.33,
      timeEntryCount: 2,
      hiddenNotes: 4,
    });
    expect(card?.timeEntries).toHaveLength(2);
    expect(card?.notes).toHaveLength(3);
  });

  test('time entries that cannot be read are marked unavailable', async () => {
    const service = {
      searchTicketNotes: jest.fn(async () => []),
      searchTimeEntries: jest.fn(async () => { throw new Error('Autotask 500'); }),
    };
    const card = await buildTicketCard(ticket, picklists as never, service as never, logger);
    expect(card?.timeEntriesUnavailable).toBe(true);
    expect(card?.timeEntries).toBeUndefined();
    expect(card?.hoursWorked).toBeUndefined();
  });
});

describe('formatTicketDetailsText', () => {
  const data = { id: 48217, ticketNumber: 'T20261112.0001', title: 'Cannot sign in' };

  test('lists time entries and says system notes were left out', () => {
    const text = formatTicketDetailsText(
      data,
      null,
      { notes: [{ title: 'Triage', description: 'Checked.', createdAt: '2026-11-23T03:22:55Z', author: 'Dana Ruiz' }], hidden: 4 },
      {
        count: 2,
        totalHours: 0.33,
        entries: [{ dateWorked: '2026-12-02T00:00:00Z', resource: 'Dana Ruiz', hoursWorked: 0.25, summary: 'Account checked.' }],
      },
    );
    expect(text).toContain('Time entries (2, 0.33 h in total, newest 1 shown):');
    expect(text).toContain('- 2026-12-02 | Dana Ruiz | 0.25 h: Account checked.');
    expect(text).toContain('Recent notes (1, newest first; 4 workflow-rule and other system notes left out');
    expect(text).toContain('- [2026-11-23T03:22:55Z | Dana Ruiz] Triage: Checked.');
  });

  test('only system notes: none from people, with the count', () => {
    const text = formatTicketDetailsText(data, null, { notes: [], hidden: 3 }, { entries: [], count: 0, totalHours: 0 });
    expect(text).toContain('Recent notes: none from people; 3 workflow-rule and other system notes left out');
    expect(text).toContain('Time entries: none');
  });

  test('partial time entries are reported as lower bounds', () => {
    const text = formatTicketDetailsText(data, null, { notes: [] }, { entries: [], count: 500, totalHours: 612.5, partial: true });
    expect(text).toContain('Time entries (at least 500, at least 612.5 h in total; only the first 500 Autotask returned were read');
  });

  test('time entries unavailable is said, with the status', () => {
    const text = formatTicketDetailsText(data, null, { notes: [] }, { entries: [], count: 0, totalHours: 0, unavailable: { status: 503 } });
    expect(text).toContain('Time entries: unavailable (the Autotask time entries lookup failed with HTTP 503');
  });
});
