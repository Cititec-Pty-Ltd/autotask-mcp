/**
 * Generic, read-only access to any Autotask REST entity: list the entity names,
 * query, count, and get one row by ID. Field descriptions come from
 * autotask_get_field_info (with includeEntityInfo for the entity's capabilities
 * and user-defined fields).
 *
 * These reach data no typed tool exposes (costs, margins, staff records), so a
 * deployment should offer them only to people allowed to see everything the
 * API user can. They never write: there is no generic create, update or delete.
 */

import type { McpTool } from './tool.handler.js';
import type { QueryFilter } from '../services/autotask-http.js';

/** Autotask REST entities these tools accept (top-level, queryable by name). */
export const GENERIC_ENTITIES: readonly string[] = [
  'ActionTypes', 'AllocationCodes', 'Appointments', 'BillingCodes', 'BillingItems',
  'ChangeRequestLinks', 'ChecklistLibraries', 'ClassificationIcons', 'Companies',
  'CompanyAlerts', 'CompanyAttachments', 'CompanyLocations', 'CompanyNotes',
  'CompanySiteConfigurations', 'CompanyTeams', 'CompanyToDos', 'ConfigurationItemCategories',
  'ConfigurationItemNotes', 'ConfigurationItemTypes', 'ConfigurationItems', 'ContactGroups',
  'Contacts', 'ContractBlocks', 'ContractCharges', 'ContractExclusionBillingCodes',
  'ContractMilestones', 'ContractNotes', 'ContractRates', 'ContractServiceAdjustments',
  'ContractServiceBundles', 'ContractServiceBundleUnits', 'ContractServiceUnits',
  'ContractServices', 'Contracts', 'Countries', 'Currencies', 'Departments', 'ExpenseItems',
  'ExpenseReports', 'Holidays', 'HolidaySets', 'InternalLocations', 'InventoryItems',
  'InventoryLocations', 'InvoiceTemplates', 'Invoices', 'Modules', 'NotificationHistory',
  'Opportunities', 'OrganizationalLevel1s', 'OrganizationalLevel2s',
  'OrganizationalLevelAssociations', 'PaymentTerms', 'Phases', 'PriceListProducts',
  'PriceListServices', 'Products', 'ProjectCharges', 'ProjectNotes', 'Projects',
  'PurchaseOrderItems', 'PurchaseOrders', 'QuoteItems', 'QuoteLocations', 'Quotes',
  'ResourceRoles', 'ResourceServiceDeskRoles', 'Resources', 'Roles', 'SalesOrders',
  'ServiceBundles', 'ServiceCallTaskResources', 'ServiceCallTasks', 'ServiceCallTicketResources',
  'ServiceCallTickets', 'ServiceCalls', 'ServiceLevelAgreementResults', 'Services', 'Skills',
  'Subscriptions', 'SurveyResults', 'TaskNotes', 'TaskSecondaryResources', 'Tasks', 'Taxes',
  'TicketAdditionalConfigurationItems', 'TicketAdditionalContacts', 'TicketAttachments',
  'TicketCategories', 'TicketChangeRequestApprovals', 'TicketChecklistItems', 'TicketCharges',
  'TicketHistory', 'TicketNotes', 'TicketRmaCredits', 'TicketSecondaryResources', 'Tickets',
  'TimeEntries', 'TimeOffRequests', 'UserDefinedFieldDefinitions', 'WorkTypeModifiers',
];

const BY_LOWER = new Map(GENERIC_ENTITIES.map((e) => [e.toLowerCase(), e]));

export const QUERY_DEFAULT_MAX = 50;
export const QUERY_MAX = 500;
export const FILTER_MAX_CONDITIONS = 25;
export const IN_MAX_VALUES = 500;

const COMPARE_OPS = new Set(['eq', 'noteq', 'gt', 'gte', 'lt', 'lte', 'beginswith', 'endswith', 'contains']);
const EXIST_OPS = new Set(['exist', 'notexist']);
const LIST_OPS = new Set(['in', 'notin']);
const GROUP_OPS = new Set(['and', 'or']);
/** Canonical spelling Autotask expects, by lower-case op. */
const OP_SPELLING: Record<string, string> = {
  eq: 'eq', noteq: 'noteq', gt: 'gt', gte: 'gte', lt: 'lt', lte: 'lte',
  beginswith: 'beginsWith', endswith: 'endsWith', contains: 'contains',
  exist: 'exist', notexist: 'notExist', in: 'in', notin: 'notIn', and: 'and', or: 'or',
};

/** The exact entity name for `name` (any casing), or an error naming close matches. */
export function resolveEntity(name: unknown): string {
  if (typeof name !== 'string' || name.trim() === '') {
    throw new Error('entity is required, e.g. "Tickets" (see autotask_list_entities)');
  }
  const exact = BY_LOWER.get(name.trim().toLowerCase());
  if (exact) return exact;
  const needle = name.trim().toLowerCase().replace(/s$/, '');
  const close = GENERIC_ENTITIES.filter((e) => e.toLowerCase().includes(needle))
    .sort((x, y) => x.length - y.length || x.localeCompare(y))
    .slice(0, 8);
  throw new Error(
    `Unknown entity "${name}".` +
      (close.length ? ` Did you mean: ${close.join(', ')}?` : '') +
      ' See autotask_list_entities.'
  );
}

function isScalar(v: unknown): boolean {
  return v === null || ['string', 'number', 'boolean'].includes(typeof v);
}

function checkField(field: unknown, where: string): string {
  // UDF names may contain spaces; reject only empty, overlong or control characters.
  // eslint-disable-next-line no-control-regex
  if (typeof field !== 'string' || field.trim() === '' || field.length > 100 || /[\u0000-\u001f\u007f]/.test(field)) {
    throw new Error(`${where}: field must be a field name (see autotask_get_field_info)`);
  }
  return field;
}

/**
 * Check a filter written in Autotask's own syntax and return it with each op
 * spelled as Autotask expects. Groups (`and`/`or` with `items`) may nest once.
 */
export function validateFilter(filter: unknown): QueryFilter[] {
  if (filter === undefined || filter === null) return [];
  if (!Array.isArray(filter)) throw new Error('filter must be an array of conditions');
  let conditions = 0;

  const walk = (items: unknown[], depth: number, path: string): QueryFilter[] =>
    items.map((raw, i) => {
      const where = `${path}[${i}]`;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${where}: each condition is an object`);
      const c = raw as Record<string, unknown>;
      const op = typeof c.op === 'string' ? c.op.toLowerCase() : '';
      if (!OP_SPELLING[op]) {
        throw new Error(`${where}: op must be one of ${Object.values(OP_SPELLING).join(', ')}`);
      }
      if (GROUP_OPS.has(op)) {
        if (depth >= 2) throw new Error(`${where}: groups can nest only one level`);
        if (!Array.isArray(c.items) || c.items.length === 0) throw new Error(`${where}: an "${op}" group needs a non-empty items array`);
        return { op: OP_SPELLING[op], items: walk(c.items, depth + 1, `${where}.items`) };
      }
      conditions += 1;
      if (conditions > FILTER_MAX_CONDITIONS) throw new Error(`filter: at most ${FILTER_MAX_CONDITIONS} conditions`);
      const out: QueryFilter & { udf?: boolean } = { op: OP_SPELLING[op], field: checkField(c.field, where) };
      if (c.udf !== undefined) {
        if (typeof c.udf !== 'boolean') throw new Error(`${where}: udf must be true or false`);
        if (c.udf) out.udf = true;
      }
      if (EXIST_OPS.has(op)) return out;
      if (LIST_OPS.has(op)) {
        if (!Array.isArray(c.value) || c.value.length === 0 || c.value.length > IN_MAX_VALUES || !c.value.every(isScalar)) {
          throw new Error(`${where}: "${op}" needs value as a list of 1 to ${IN_MAX_VALUES} plain values`);
        }
        out.value = c.value;
        return out;
      }
      if (COMPARE_OPS.has(op)) {
        if (!('value' in c) || !isScalar(c.value)) throw new Error(`${where}: "${op}" needs a plain value (text, number, true/false or null)`);
        out.value = c.value;
        return out;
      }
      throw new Error(`${where}: unsupported op`);
    });

  return walk(filter, 1, 'filter');
}

/** Whole number in [min, max], or the default when absent. */
export function intArg(v: unknown, name: string, dflt: number | undefined, min: number, max: number): number | undefined {
  if (v === undefined || v === null) return dflt;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  }
  return v;
}

const FILTER_SCHEMA = {
  type: 'array',
  description:
    'Conditions in Autotask REST syntax, all of which must match. Each is {"op","field","value"}; ' +
    'op is eq, noteq, gt, gte, lt, lte, beginsWith, endsWith, contains, exist, notExist, in or notIn ' +
    '(in/notIn take a list). Group with {"op":"or","items":[...]} (one level of nesting). ' +
    'For a user-defined field add "udf": true and use its name. Dates are ISO 8601. ' +
    'Field names and picklist values: autotask_get_field_info. Omit for every row.',
  items: { type: 'object', additionalProperties: true },
};

const ENTITY_SCHEMA = {
  type: 'string',
  description: 'Autotask REST entity name, e.g. "Tickets", "ContractServiceUnits" (see autotask_list_entities)',
};

export const GENERIC_ENTITY_TOOLS: McpTool[] = [
  {
    name: 'autotask_list_entities',
    description:
      'Read-only. The Autotask entity names autotask_query_entity, autotask_count_entities and autotask_get_entity accept. ' +
      'Use it to find the entity for data no other tool covers; then autotask_get_field_info for its fields.',
    annotations: { title: 'List Autotask entities', readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Only names containing this text (any casing), e.g. "contract"' },
      },
    },
  },
  {
    name: 'autotask_query_entity',
    description:
      'Read-only. Rows of any Autotask entity matching a filter, in ID order. Prefer the specific search tools when one fits; ' +
      'use this for data they do not cover. Returns at most maxRecords rows; when more match, nextAfterId is set: pass it as afterId for the next rows.',
    annotations: { title: 'Query an Autotask entity', readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        entity: ENTITY_SCHEMA,
        filter: FILTER_SCHEMA,
        includeFields: {
          type: 'array',
          items: { type: 'string' },
          description: 'Only these fields in each row (id is always included). Omit for all fields.',
        },
        maxRecords: { type: 'number', description: `Rows to return, 1 to ${QUERY_MAX}. Default ${QUERY_DEFAULT_MAX}.` },
        afterId: { type: 'number', description: 'Only rows with an ID above this (the nextAfterId of the previous call)' },
      },
      required: ['entity'],
    },
  },
  {
    name: 'autotask_count_entities',
    description: 'Read-only. How many rows of an Autotask entity match a filter, without fetching them.',
    annotations: { title: 'Count Autotask entity rows', readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: { entity: ENTITY_SCHEMA, filter: FILTER_SCHEMA },
      required: ['entity'],
    },
  },
  {
    name: 'autotask_get_entity',
    description: 'Read-only. One row of any Autotask entity by its ID, with all its fields.',
    annotations: { title: 'Get an Autotask entity row', readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: { entity: ENTITY_SCHEMA, id: { type: 'number', description: 'Row ID' } },
      required: ['entity', 'id'],
    },
  },
];

export const GENERIC_ENTITY_TOOL_NAMES = GENERIC_ENTITY_TOOLS.map((t) => t.name);

/** The service calls the generic tools need. */
export interface GenericEntityService {
  queryEntity(entity: string, filter: QueryFilter[], opts: { maxRecords: number; includeFields?: string[] | undefined }): Promise<any[]>;
  countEntity(entity: string, filter: QueryFilter[]): Promise<number>;
  getEntity(entity: string, id: number): Promise<any | null>;
}

type Result = { result: any; message: string };

/** Handlers for the generic tools, keyed by tool name. */
export function genericEntityHandlers(s: GenericEntityService): Array<[string, (a: any) => Promise<Result>]> {
  return [
    ['autotask_list_entities', async (a) => {
      const q = typeof a?.search === 'string' ? a.search.trim().toLowerCase() : '';
      const names = q ? GENERIC_ENTITIES.filter((e) => e.toLowerCase().includes(q)) : [...GENERIC_ENTITIES];
      return { result: { entities: names }, message: `${names.length} Autotask entities` };
    }],

    ['autotask_query_entity', async (a) => {
      const entity = resolveEntity(a?.entity);
      const filter = validateFilter(a?.filter);
      const maxRecords = intArg(a?.maxRecords, 'maxRecords', QUERY_DEFAULT_MAX, 1, QUERY_MAX)!;
      const afterId = intArg(a?.afterId, 'afterId', undefined, 0, Number.MAX_SAFE_INTEGER);
      let includeFields: string[] | undefined;
      if (a?.includeFields !== undefined) {
        if (!Array.isArray(a.includeFields) || !a.includeFields.every((f: unknown) => typeof f === 'string' && f.trim() !== '')) {
          throw new Error('includeFields must be a list of field names');
        }
        includeFields = Array.from(new Set(['id', ...a.includeFields.map((f: string) => f.trim())]));
      }
      const full: QueryFilter[] = [...filter];
      if (afterId !== undefined) full.push({ op: 'gt', field: 'id', value: afterId });
      if (full.length === 0) full.push({ op: 'gte', field: 'id', value: 0 });

      const rows = await s.queryEntity(entity, full, { maxRecords, includeFields });
      const items = [...rows].sort((x, y) => Number(x?.id ?? 0) - Number(y?.id ?? 0));
      const more = items.length >= maxRecords;
      const result: Record<string, unknown> = { entity, count: items.length, items };
      if (more && items.length > 0) result.nextAfterId = items[items.length - 1].id;
      return {
        result,
        message: more
          ? `${items.length} ${entity} rows (more match: pass afterId ${result.nextAfterId} for the next rows)`
          : `${items.length} ${entity} rows`,
      };
    }],

    ['autotask_count_entities', async (a) => {
      const entity = resolveEntity(a?.entity);
      const filter = validateFilter(a?.filter);
      const n = await s.countEntity(entity, filter.length ? filter : [{ op: 'gte', field: 'id', value: 0 }]);
      return { result: { entity, count: n }, message: `${n} ${entity} rows match` };
    }],

    ['autotask_get_entity', async (a) => {
      const entity = resolveEntity(a?.entity);
      const id = intArg(a?.id, 'id', undefined, 0, Number.MAX_SAFE_INTEGER);
      if (id === undefined) throw new Error('id is required');
      const row = await s.getEntity(entity, id);
      if (!row) return { result: { entity, id, found: false }, message: `${entity} ${id} not found` };
      return { result: { entity, found: true, item: row }, message: `${entity} ${id}` };
    }],
  ];
}
