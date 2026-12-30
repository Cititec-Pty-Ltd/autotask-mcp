/**
 * Find the tickets that mention a reference number (a vendor case, order or
 * serial number) anywhere people write one: the ticket itself, its notes and its
 * time entries. autotask_search_tickets reads only titles and descriptions, so
 * it misses a case number a technician recorded in a note or a time entry.
 *
 * Read-only. Returns short extracts around the reference, not whole notes.
 */

import type { McpTool } from './tool.handler.js';
import type { QueryFilter } from '../services/autotask-http.js';
import { AutotaskRateLimitError } from '../services/autotask-http.js';

export const FIND_REFERENCE_TOOL_NAME = 'autotask_find_ticket_reference';

export const REFERENCE_MIN_LENGTH = 4;
export const REFERENCE_MAX_LENGTH = 100;
export const DEFAULT_LOOKBACK_DAYS = 365;
/** Rows read from each of tickets, notes and time entries. */
export const ROWS_PER_SOURCE = 200;
export const MAX_TICKETS = 25;
export const MAX_MATCHES_PER_TICKET = 5;
const EXTRACT_CONTEXT = 80;
/** Company type picklist value for a customer (a system value in Autotask). */
const COMPANY_TYPE_CUSTOMER = 1;

export const FIND_REFERENCE_TOOL: McpTool = {
  name: FIND_REFERENCE_TOOL_NAME,
  description:
    'Find tickets by a reference number: a vendor case number (HP, Dell, Microsoft), order, quote, RMA or serial number. ' +
    'Searches ticket titles, descriptions, resolutions, purchase order numbers and external IDs, AND the text of ticket notes and time entries, ' +
    'in every status including Complete. Use this instead of autotask_search_tickets whenever someone gives a reference number, because ' +
    'technicians often record it only in a note or time entry. Customer tickets are listed before vendor tickets, each with where the reference was found.',
  annotations: { title: 'Find tickets by reference number', readOnlyHint: true },
  inputSchema: {
    type: 'object',
    properties: {
      reference: {
        type: 'string',
        description:
          `The reference exactly as written, e.g. "5012345678". ${REFERENCE_MIN_LENGTH} to ${REFERENCE_MAX_LENGTH} characters with at least one digit; upper and lower case match. ` +
          'Not for ordinary words: use autotask_search_tickets for those.',
      },
      since: {
        type: 'string',
        description: `Only tickets created, notes added and time worked on or after this date (ISO format, e.g. 2026-01-01). Default: the last ${DEFAULT_LOOKBACK_DAYS} days.`,
      },
    },
    required: ['reference'],
  },
};

export interface ReferenceSearchDeps {
  queryEntity(entity: string, filter: QueryFilter[], opts: { maxRecords: number; includeFields?: string[] | undefined }): Promise<any[]>;
  /** Status label for a ticket status ID. */
  statusLabel(id: number): Promise<string | null>;
  now?: () => Date;
}

interface Match {
  in: string;
  date?: string;
  extract: string;
}

interface Source {
  entity: 'Tickets' | 'TicketNotes' | 'TimeEntries';
  label: string;
  dateField: string;
  fields: Array<[field: string, where: string]>;
  extra: string[];
}

const TICKET_FIELDS = ['id', 'ticketNumber', 'title', 'status', 'companyID', 'assignedResourceID', 'createDate'];

const SOURCES: readonly Source[] = [
  {
    entity: 'Tickets',
    label: 'tickets',
    dateField: 'createDate',
    fields: [
      ['title', 'ticket title'],
      ['description', 'ticket description'],
      ['resolution', 'ticket resolution'],
      ['purchaseOrderNumber', 'purchase order number'],
      ['externalID', 'external ID'],
    ],
    extra: TICKET_FIELDS,
  },
  {
    entity: 'TicketNotes',
    label: 'ticket notes',
    dateField: 'createDateTime',
    fields: [['title', 'note title'], ['description', 'note']],
    extra: ['id', 'ticketID'],
  },
  {
    entity: 'TimeEntries',
    label: 'time entries',
    dateField: 'dateWorked',
    fields: [['summaryNotes', 'time entry'], ['internalNotes', 'time entry (internal note)']],
    extra: ['id', 'ticketID'],
  },
];

export function parseReference(value: unknown): string {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (text.length < REFERENCE_MIN_LENGTH || text.length > REFERENCE_MAX_LENGTH || !/\d/.test(text)) {
    throw new Error(
      `reference must be ${REFERENCE_MIN_LENGTH} to ${REFERENCE_MAX_LENGTH} characters with at least one digit, e.g. a case, order or serial number. ` +
      'To search for words, use autotask_search_tickets.'
    );
  }
  return text;
}

export function parseSince(value: unknown, now: Date): string {
  if (value === undefined || value === null || value === '') {
    return new Date(now.getTime() - DEFAULT_LOOKBACK_DAYS * 24 * 60 * 60 * 1000).toISOString();
  }
  const time = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(time)) throw new Error('since must be a date in ISO format, e.g. 2026-01-01');
  return new Date(time).toISOString();
}

/** The text around the first mention of `needle`, on one line; null when it is not there. */
export function extractAround(text: unknown, needle: string): string | null {
  if (typeof text !== 'string') return null;
  const at = text.toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0) return null;
  const start = Math.max(0, at - EXTRACT_CONTEXT);
  const end = Math.min(text.length, at + needle.length + EXTRACT_CONTEXT);
  const body = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '...' : ''}${body}${end < text.length ? '...' : ''}`;
}

export async function findTicketReference(
  args: { reference?: unknown; since?: unknown } | undefined,
  deps: ReferenceSearchDeps
): Promise<{ result: Record<string, unknown>; message: string }> {
  const reference = parseReference(args?.reference);
  const since = parseSince(args?.since, deps.now?.() ?? new Date());

  const settled = await Promise.allSettled(SOURCES.map((source) => {
    const filter: QueryFilter[] = [
      { op: 'gte', field: source.dateField, value: since },
      { op: 'or', items: source.fields.map(([field]) => ({ op: 'contains', field, value: reference })) },
    ];
    // Time entries also hold project task and regular time, which have no ticket.
    if (source.entity === 'TimeEntries') filter.push({ op: 'exist', field: 'ticketID' });
    return deps.queryEntity(source.entity, filter, {
      maxRecords: ROWS_PER_SOURCE,
      includeFields: Array.from(new Set([...source.extra, source.dateField, ...source.fields.map(([field]) => field)])),
    });
  }));

  const failures = settled.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []));
  // Autotask asked for a pause, or nothing could be read: that is an error, not "no tickets".
  const rateLimited = failures.find((e) => e instanceof AutotaskRateLimitError);
  if (rateLimited) throw rateLimited;
  if (failures.length === SOURCES.length) throw failures[0];

  const warnings: string[] = [];
  const tickets = new Map<number, any>();
  const matches = new Map<number, Match[]>();

  settled.forEach((outcome, i) => {
    const source = SOURCES[i]!;
    if (outcome.status === 'rejected') {
      warnings.push(`The ${source.label} could not be searched, so tickets may be missing.`);
      return;
    }
    if (outcome.value.length >= ROWS_PER_SOURCE) {
      warnings.push(`Only the first ${ROWS_PER_SOURCE} matching ${source.label} were read, so newer ones may be missing: pass a later since date.`);
    }
    for (const row of outcome.value) {
      const ticketID = source.entity === 'Tickets' ? row?.id : row?.ticketID;
      if (typeof ticketID !== 'number') continue;
      if (source.entity === 'Tickets') tickets.set(ticketID, row);
      const list = matches.get(ticketID) ?? [];
      for (const [field, where] of source.fields) {
        const extract = extractAround(row[field], reference);
        if (extract === null) continue;
        const date = row[source.dateField];
        list.push({ in: where, ...(typeof date === 'string' && { date }), extract });
      }
      matches.set(ticketID, list);
    }
  });

  // Newest tickets first: IDs rise with creation.
  const ids = [...matches.keys()].sort((a, b) => b - a);
  const missing = ids.filter((id) => !tickets.has(id));
  if (missing.length > 0) {
    try {
      const rows = await deps.queryEntity('Tickets', [{ op: 'in', field: 'id', value: missing }], {
        maxRecords: missing.length,
        includeFields: TICKET_FIELDS,
      });
      for (const row of rows) if (typeof row?.id === 'number') tickets.set(row.id, row);
    } catch (error) {
      if (error instanceof AutotaskRateLimitError) throw error;
      warnings.push('Some ticket details could not be read; those tickets show only their ticket ID.');
    }
  }

  const companies = new Map<number, any>();
  const companyIDs = [...new Set([...tickets.values()].map((t) => t.companyID).filter((id) => typeof id === 'number'))];
  if (companyIDs.length > 0) {
    try {
      const rows = await deps.queryEntity('Companies', [{ op: 'in', field: 'id', value: companyIDs }], {
        maxRecords: companyIDs.length,
        includeFields: ['id', 'companyName', 'companyType'],
      });
      for (const row of rows) if (typeof row?.id === 'number') companies.set(row.id, row);
    } catch (error) {
      if (error instanceof AutotaskRateLimitError) throw error;
      warnings.push('Company names could not be read, so customer tickets are not listed first.');
    }
  }

  const isCustomer = (id: number): boolean =>
    companies.get(tickets.get(id)?.companyID)?.companyType === COMPANY_TYPE_CUSTOMER;
  const ordered = [...ids.filter(isCustomer), ...ids.filter((id) => !isCustomer(id))];
  const shown = ordered.slice(0, MAX_TICKETS);
  if (ordered.length > shown.length) {
    warnings.push(`${ordered.length} tickets mention this; the first ${shown.length} are listed. Pass a later since date or a longer reference to narrow it.`);
  }

  // Names are a convenience: a failed lookup leaves the ID. The tickets are already found, so a
  // rate limit here does not throw them away: it ends the lookups and is reported with the wait.
  let paused = false;
  const optional = async <T>(lookup: () => Promise<T>, fallback: T): Promise<T> => {
    if (paused) return fallback;
    try {
      return await lookup();
    } catch (error) {
      if (error instanceof AutotaskRateLimitError) {
        paused = true;
        warnings.push(
          'Autotask\'s rate limit was reached while reading names, so some statuses or people show as IDs. ' +
          `Wait at least ${error.retryAfterSeconds} seconds before the next Autotask call.`
        );
      }
      return fallback;
    }
  };

  // One request for every assignee. The shared name cache is not used here because it turns a
  // rate limit into "Unknown Resource".
  const people = new Map<number, string>();
  const assigneeIDs = [...new Set(shown.map((id) => tickets.get(id)?.assignedResourceID).filter((id) => typeof id === 'number'))];
  if (assigneeIDs.length > 0) {
    const rows = await optional(() => deps.queryEntity('Resources', [{ op: 'in', field: 'id', value: assigneeIDs }], {
      maxRecords: assigneeIDs.length,
      includeFields: ['id', 'firstName', 'lastName'],
    }), []);
    for (const row of rows) {
      const name = [row?.firstName, row?.lastName].filter(Boolean).join(' ');
      if (typeof row?.id === 'number' && name) people.set(row.id, name);
    }
  }

  const items: Array<Record<string, unknown>> = [];
  for (const id of shown) {
    const ticket = tickets.get(id);
    const found = matches.get(id) ?? [];
    const company = companies.get(ticket?.companyID);
    const status = typeof ticket?.status === 'number'
      ? await optional(() => deps.statusLabel(ticket.status), null)
      : null;
    items.push({
      ticketID: id,
      ...(ticket && {
        ticketNumber: ticket.ticketNumber,
        title: ticket.title,
        status: status ?? ticket.status,
        companyID: ticket.companyID,
        ...(company && { company: company.companyName, isCustomer: isCustomer(id) }),
        ...(typeof ticket.assignedResourceID === 'number' && { assignedTo: people.get(ticket.assignedResourceID) ?? ticket.assignedResourceID }),
        createDate: ticket.createDate,
      }),
      foundIn: found.slice(0, MAX_MATCHES_PER_TICKET),
      ...(found.length > MAX_MATCHES_PER_TICKET && { moreMatches: found.length - MAX_MATCHES_PER_TICKET }),
    });
  }

  const from = since.slice(0, 10);
  return {
    result: { reference, since, count: ordered.length, tickets: items, ...(warnings.length > 0 && { warnings }) },
    message: ordered.length === 0
      ? `No ticket, note or time entry since ${from} mentions "${reference}"` +
        (warnings.length > 0 ? `. ${warnings.join(' ')}` : '. Pass an earlier since date to look further back.')
      : `${ordered.length} ticket${ordered.length === 1 ? '' : 's'} mention${ordered.length === 1 ? 's' : ''} "${reference}" (since ${from})` +
        (warnings.length > 0 ? `. ${warnings.join(' ')}` : ''),
  };
}
