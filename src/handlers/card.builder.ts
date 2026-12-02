// Ticket-card payload builder for the MCP Apps (SEP-1865) UI surface.
//
// autotask_get_ticket_details results get a normalized `_card` object attached
// (see tool.handler.ts) that the ui:// ticket card renders from. The card is
// progressive enhancement: every step here is best-effort, and a null return
// simply means the host renders no card while the JSON payload is unchanged.

import { AutotaskService } from '../services/autotask.service.js';
import { PicklistCache } from '../services/picklist.cache.js';
import { Logger } from '../utils/logger.js';
import { vendorStatus } from '../utils/vendor-error.js';

export const TICKET_CARD_RESOURCE_URI = 'ui://autotask/ticket-card.html';

/** MCP Apps resource MIME (RESOURCE_MIME_TYPE in @modelcontextprotocol/ext-apps). */
export const MCP_APP_RESOURCE_MIME = 'text/html;profile=mcp-app';

/**
 * Tool `_meta` advertising the card. Carries both the canonical flat key
 * (RESOURCE_URI_META_KEY in ext-apps) and the nested form ext-apps'
 * registerAppTool emits, so any MCP Apps host revision finds it.
 */
export const TICKET_CARD_META = {
  'ui/resourceUri': TICKET_CARD_RESOURCE_URI,
  ui: { resourceUri: TICKET_CARD_RESOURCE_URI },
} as const;

/** Mirror of Brand in ui/ticket-card.ts — keep in sync. */
export interface CardBrand {
  name?: string;
  logoUrl?: string;
  primaryColor?: string;
  accentColor?: string;
  bg?: string;
  text?: string;
}

const BRAND_INJECT_MARKER = /<!--\s*BRAND_INJECT[\s\S]*?-->/;

/**
 * Operator branding from MCP_BRAND_* env vars. The card ships neutral (this is
 * a published server); self-hosters brand it without rebuilding by setting
 * these, and a gateway can inject window.__BRAND__ per-org the same way.
 */
export function resolveBrandFromEnv(
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {},
): CardBrand {
  const brand: CardBrand = {};
  if (env.MCP_BRAND_NAME) brand.name = env.MCP_BRAND_NAME;
  if (env.MCP_BRAND_LOGO_URL) brand.logoUrl = env.MCP_BRAND_LOGO_URL;
  if (env.MCP_BRAND_PRIMARY_COLOR) brand.primaryColor = env.MCP_BRAND_PRIMARY_COLOR;
  if (env.MCP_BRAND_ACCENT_COLOR) brand.accentColor = env.MCP_BRAND_ACCENT_COLOR;
  if (env.MCP_BRAND_BG) brand.bg = env.MCP_BRAND_BG;
  if (env.MCP_BRAND_TEXT) brand.text = env.MCP_BRAND_TEXT;
  return brand;
}

/**
 * Replace the card's BRAND_INJECT marker with a window.__BRAND__ script.
 * An empty brand returns the HTML unchanged (neutral defaults). "<" is
 * escaped so brand values can never break out of the script element.
 */
export function applyBrandInjection(html: string, brand: CardBrand): string {
  if (Object.keys(brand).length === 0) return html;
  const json = JSON.stringify(brand).replace(/</g, '\\u003c');
  return html.replace(BRAND_INJECT_MARKER, `<script>window.__BRAND__=${json}</script>`);
}

/** Mirror of TicketCard in ui/ticket-card.ts — keep in sync. */
export interface TicketCard {
  id: number;
  ticketNumber: string;
  title: string;
  status?: string;
  priority?: string;
  company?: string;
  assignedTo?: string;
  queue?: string;
  createDate?: string;
  dueDateTime?: string;
  estimatedHours?: number;
  /** The person the ticket is for (the ticket contact's name). */
  contact?: string;
  /** What the ticket is about: the ticket description, trimmed. */
  description?: string;
  resolution?: string;
  completedDate?: string;
  contract?: string;
  /** Hours logged on the ticket: the sum of its time entries. */
  hoursWorked?: number;
  /** Newest first, workflow-rule and other system notes left out. */
  notes: CardNote[];
  /** How many workflow-rule and other system notes were left out. */
  hiddenNotes?: number;
  /** Newest first, at most CARD_TIME_ENTRY_LIMIT. */
  timeEntries?: CardTimeEntry[];
  /** How many time entries the ticket has (timeEntries holds only the newest). */
  timeEntryCount?: number;
  /** The time entries could not be read (not the same as none). */
  timeEntriesUnavailable?: boolean;
  /** More time entries than were read: count and hoursWorked are lower bounds. */
  timeEntriesPartial?: boolean;
  noteDefaults?: { noteType: number; publish: number };
}

/** Mirror of CardNote in ui/ticket-card.ts — keep in sync. */
export interface CardNote {
  title?: string;
  description: string;
  createdAt?: string;
  author?: string;
}

/** Mirror of CardTimeEntry in ui/ticket-card.ts — keep in sync. */
export interface CardTimeEntry {
  dateWorked?: string;
  resource?: string;
  hoursWorked: number;
  summary: string;
}

/** Resolves a resource ID to a display name, or null when it can't. */
export type ResourceNameResolver = (resourceId: number) => Promise<string | null>;

const CARD_NOTE_LIMIT = 5;
const CARD_NOTE_MAX_LENGTH = 500;
/** Notes read per ticket. Autotask returns them oldest first, so the newest are found by reading them all. */
const CARD_NOTE_FETCH = 500;
const CARD_TIME_ENTRY_LIMIT = 5;
const CARD_TIME_ENTRY_FETCH = 500;
const CARD_DESCRIPTION_MAX_LENGTH = 1500;

/**
 * TicketNotes noteType values Autotask writes itself (system picklist values,
 * the same in every tenant): Duplicate Ticket Note (15), Outsource Workflow
 * Note (16), Workflow Rule Note - Task (13), Workflow Rule Action Note (91),
 * Forward/Modify Note (92), Merged Into Ticket (93), Absorbed Another Ticket
 * (94), Copied to Project (95).
 */
const SYSTEM_NOTE_TYPES = new Set([13, 15, 16, 91, 92, 93, 94, 95]);
/** Workflow-rule notes written as ordinary note types (for example the copy of a notification email). */
const WORKFLOW_NOTE_TITLE = /^(workflow rule ".*" fired\.?|notification sent via workflow rule\b)/i;

/** True for a note Autotask wrote itself (a workflow rule firing, a forward, a merge), not a person. */
export function isSystemNote(note: { noteType?: unknown; title?: unknown }): boolean {
  if (SYSTEM_NOTE_TYPES.has(Number(note.noteType))) return true;
  return typeof note.title === 'string' && WORKFLOW_NOTE_TITLE.test(note.title.trim());
}

function timeOf(value: unknown): number {
  const t = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isNaN(t) ? -Infinity : t;
}

function trimText(value: unknown, max: number): string {
  return String(value ?? '').trim().slice(0, max);
}

/**
 * Build the renderable card from an (already enhanced) ticket. `ticket` is the
 * enhanceItems output, so `company` / `assignedTo` are resolved name strings
 * when the mapping succeeded.
 */
export async function buildTicketCard(
  ticket: Record<string, any>,
  picklists: PicklistCache,
  service: AutotaskService,
  logger: Logger,
  prefetchedNotes?: RecentTicketNotes,
  prefetchedTimeEntries?: TicketTimeEntries,
  resolveName?: ResourceNameResolver,
): Promise<TicketCard | null> {
  if (typeof ticket?.id !== 'number' || !ticket.ticketNumber || !ticket.title) {
    return null;
  }

  const card: TicketCard = {
    id: ticket.id,
    ticketNumber: String(ticket.ticketNumber),
    title: String(ticket.title),
    notes: [],
  };
  if (typeof ticket.company === 'string') card.company = ticket.company;
  if (typeof ticket.assignedTo === 'string') card.assignedTo = ticket.assignedTo;
  if (ticket.createDate) card.createDate = String(ticket.createDate);
  if (ticket.dueDateTime) card.dueDateTime = String(ticket.dueDateTime);
  if (typeof ticket.estimatedHours === 'number') card.estimatedHours = ticket.estimatedHours;
  const contact = typeof ticket.contact === 'string' ? ticket.contact : ticket.contact?.name;
  if (typeof contact === 'string' && contact.trim()) card.contact = contact.trim();
  const description = trimText(ticket.description, CARD_DESCRIPTION_MAX_LENGTH);
  if (description) card.description = description;
  const resolution = trimText(ticket.resolution, CARD_DESCRIPTION_MAX_LENGTH);
  if (resolution) card.resolution = resolution;
  if (ticket.completedDate) card.completedDate = String(ticket.completedDate);
  const contract = typeof ticket.contract === 'string' ? ticket.contract : ticket.contract?.name;
  if (typeof contract === 'string' && contract.trim()) card.contract = contract.trim();

  // Picklist labels — one cached getFieldInfo('Tickets') behind all three.
  const status = await picklistLabel(picklists, 'Tickets', 'status', ticket.status, logger);
  const priority = await picklistLabel(picklists, 'Tickets', 'priority', ticket.priority, logger);
  const queue = await picklistLabel(picklists, 'Tickets', 'queueID', ticket.queueID, logger);
  if (status) card.status = status;
  if (priority) card.priority = priority;
  if (queue) card.queue = queue;

  // Recent notes give the card (and its add-note round-trip) visible context.
  // A caller that already fetched them (the ticket-detail handler) passes
  // them in so the notes are requested once.
  const recent = prefetchedNotes ?? await fetchRecentTicketNotes(ticket.id, service, logger, resolveName);
  card.notes = recent.notes;
  if (recent.hidden) card.hiddenNotes = recent.hidden;

  const time = prefetchedTimeEntries ?? await fetchTicketTimeEntries(ticket.id, service, logger, resolveName);
  if (time.unavailable) {
    card.timeEntriesUnavailable = true;
  } else {
    card.timeEntries = time.entries;
    card.timeEntryCount = time.count;
    card.hoursWorked = time.totalHours;
    if (time.partial) card.timeEntriesPartial = true;
  }

  const noteDefaults = await resolveNoteDefaults(picklists, logger);
  if (noteDefaults) card.noteDefaults = noteDefaults;

  return card;
}

/**
 * Result of a recent-notes fetch. `unavailable` means the fetch failed, which
 * is not the same as a ticket with no notes. `status` is the vendor HTTP
 * status when the error carried one.
 */
export interface RecentTicketNotes {
  notes: TicketCard['notes'];
  unavailable?: { status?: number };
  /** Workflow-rule and other system notes left out. */
  hidden?: number;
  /** The ticket has more notes than were read (CARD_NOTE_FETCH), so newer ones may be missing. */
  partial?: boolean;
}

/** Result of a time-entries fetch for one ticket. */
export interface TicketTimeEntries {
  /** Newest first, at most CARD_TIME_ENTRY_LIMIT. */
  entries: CardTimeEntry[];
  count: number;
  totalHours: number;
  unavailable?: { status?: number };
  /**
   * The ticket has more time entries than were read (CARD_TIME_ENTRY_FETCH):
   * count and totalHours are lower bounds and newer entries may be missing.
   */
  partial?: boolean;
}

/**
 * The ticket's most recent notes, trimmed for display. Best-effort: a failed
 * fetch never throws. It logs a warning and returns `unavailable` so callers
 * can say the notes couldn't be read rather than "none" (WYREAI-527).
 */
export async function fetchRecentTicketNotes(
  ticketId: number,
  service: AutotaskService,
  logger: Logger,
  resolveName?: ResourceNameResolver,
): Promise<RecentTicketNotes> {
  try {
    const all = await service.searchTicketNotes(ticketId, { pageSize: CARD_NOTE_FETCH });
    const people = all.filter((n) => !isSystemNote(n));
    // Autotask returns notes oldest first: newest first by creation time, then by ID.
    const newest = people
      .map((n, i) => ({ n, i }))
      .sort((a, b) =>
        timeOf(b.n.createDateTime) - timeOf(a.n.createDateTime)
        || (Number(b.n.id) || 0) - (Number(a.n.id) || 0)
        || b.i - a.i)
      .slice(0, CARD_NOTE_LIMIT)
      .map(({ n }) => n);
    const notes: CardNote[] = [];
    for (const n of newest) {
      const note: CardNote = {
        description: String(n.description ?? '').slice(0, CARD_NOTE_MAX_LENGTH),
      };
      if (n.title) note.title = String(n.title);
      if (n.createDateTime) note.createdAt = String(n.createDateTime);
      const author = await noteAuthor(n, resolveName);
      if (author) note.author = author;
      notes.push(note);
    }
    const result: RecentTicketNotes = { notes };
    const hidden = all.length - people.length;
    if (hidden > 0) result.hidden = hidden;
    if (all.length >= CARD_NOTE_FETCH) result.partial = true;
    return result;
  } catch (error) {
    const status = vendorStatus(error);
    logger.warn(
      `Ticket ${ticketId} notes lookup failed${status !== undefined ? ` (HTTP ${status})` : ''}; returning the ticket without notes`,
    );
    return { notes: [], unavailable: status !== undefined ? { status } : {} };
  }
}

async function noteAuthor(
  note: Record<string, any>,
  resolveName?: ResourceNameResolver,
): Promise<string | undefined> {
  if (note.createdByContactID != null) return 'Contact';
  if (resolveName && typeof note.creatorResourceID === 'number') {
    try {
      return (await resolveName(note.creatorResourceID)) ?? undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * The ticket's time entries: the newest few for display, plus how many there
 * are and the hours logged in total. Best-effort like the notes: a failed fetch
 * never throws and returns `unavailable`, which is not the same as none.
 */
export async function fetchTicketTimeEntries(
  ticketId: number,
  service: AutotaskService,
  logger: Logger,
  resolveName?: ResourceNameResolver,
): Promise<TicketTimeEntries> {
  try {
    const all = await service.searchTimeEntries({ ticketId, pageSize: CARD_TIME_ENTRY_FETCH } as any);
    const totalHours = Math.round(
      all.reduce((sum, e) => sum + (Number.isFinite(Number(e.hoursWorked)) ? Number(e.hoursWorked) : 0), 0) * 100,
    ) / 100;
    const newest = all
      .map((e, i) => ({ e, i }))
      .sort((a, b) =>
        timeOf((b.e as any).dateWorked) - timeOf((a.e as any).dateWorked)
        || (Number(b.e.id) || 0) - (Number(a.e.id) || 0)
        || b.i - a.i)
      .slice(0, CARD_TIME_ENTRY_LIMIT)
      .map(({ e }) => e as Record<string, any>);
    const entries: CardTimeEntry[] = [];
    for (const e of newest) {
      const entry: CardTimeEntry = {
        hoursWorked: Number(e.hoursWorked) || 0,
        summary: trimText(e.summaryNotes, CARD_NOTE_MAX_LENGTH),
      };
      if (e.dateWorked) entry.dateWorked = String(e.dateWorked);
      if (resolveName && typeof e.resourceID === 'number') {
        try {
          const name = await resolveName(e.resourceID);
          if (name) entry.resource = name;
        } catch {
          /* name is optional */
        }
      }
      entries.push(entry);
    }
    const result: TicketTimeEntries = { entries, count: all.length, totalHours };
    if (all.length >= CARD_TIME_ENTRY_FETCH) result.partial = true;
    return result;
  } catch (error) {
    const status = vendorStatus(error);
    logger.warn(
      `Ticket ${ticketId} time entries lookup failed${status !== undefined ? ` (HTTP ${status})` : ''}; returning the ticket without them`,
    );
    return { entries: [], count: 0, totalHours: 0, unavailable: status !== undefined ? { status } : {} };
  }
}

async function picklistLabel(
  picklists: PicklistCache,
  entity: string,
  fieldName: string,
  value: unknown,
  logger: Logger,
): Promise<string | undefined> {
  if (value == null) return undefined;
  try {
    const values = await picklists.getPicklistValues(entity, fieldName);
    return values.find((v) => String(v.value) === String(value))?.label ?? `#${value}`;
  } catch (error) {
    logger.debug(`Ticket card: picklist lookup failed for ${entity}.${fieldName}`, error);
    return undefined;
  }
}

/**
 * Resolve tenant-safe defaults for the card's "Add note" button.
 * autotask_create_ticket_note requires noteType + publish picklist IDs, which
 * are tenant-specific — the card must never guess them.
 *
 * publish controls client-portal visibility, so only an explicitly
 * internal-labeled value is acceptable as a default. No internal option →
 * no noteDefaults → the card renders read-only. Fail-safe by construction.
 */
async function resolveNoteDefaults(
  picklists: PicklistCache,
  logger: Logger,
): Promise<{ noteType: number; publish: number } | undefined> {
  try {
    const [noteTypes, publishValues] = await Promise.all([
      picklists.getPicklistValues('TicketNotes', 'noteType'),
      picklists.getPicklistValues('TicketNotes', 'publish'),
    ]);

    const noteType =
      noteTypes.find((v) => /task note|general|note/i.test(v.label)) ?? noteTypes[0];
    const publish = publishValues.find((v) => /internal/i.test(v.label));
    if (!noteType || !publish) return undefined;

    const noteTypeId = parseInt(noteType.value, 10);
    const publishId = parseInt(publish.value, 10);
    if (!Number.isFinite(noteTypeId) || !Number.isFinite(publishId)) return undefined;

    return { noteType: noteTypeId, publish: publishId };
  } catch (error) {
    logger.debug('Ticket card: note-default resolution failed, card renders read-only', error);
    return undefined;
  }
}
