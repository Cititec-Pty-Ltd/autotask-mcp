// Write tools for the Autotask service catalogue: services, service bundles and the services in a
// bundle, each with the checks that run before anything is sent. The two read-only check tools run
// the same plan as the writes, so a caller (or an approval step) sees the same refusals, the old
// and new values and the price warnings first.
//
// Field lists adapted from WYRE-AI/autotask-mcp#437 (shaank0).

import type { McpTool } from './tool.handler.js';
import type { FieldInfo } from '../services/picklist.cache.js';
import { AutotaskRateLimitError } from '../services/autotask-http.js';

type Properties = Record<string, Record<string, any>>;
type Row = Record<string, any>;
type Result = { result: any; message: string };
type Entity = 'Services' | 'ServiceBundles';

/** The service calls these tools need. */
export interface CatalogService {
  getService(id: number): Promise<any | null>;
  getServiceBundle(id: number): Promise<any | null>;
  getBillingCode(id: number): Promise<any | null>;
  findCatalogItemsLike(entity: Entity, name: string): Promise<any[]>;
  countEntity(entity: string, filter: Array<{ op: string; field: string; value: any }>): Promise<number>;
  listServiceBundleServices(serviceBundleId: number): Promise<any[]>;
  createCatalogItem(entity: Entity, body: Row): Promise<number>;
  updateCatalogItem(entity: Entity, id: number, changes: Row): Promise<void>;
  deleteServiceBundle(id: number): Promise<void>;
  addServiceToBundle(serviceBundleId: number, serviceId: number): Promise<number>;
  removeServiceFromBundle(serviceBundleId: number, rowId: number): Promise<void>;
}

const COST = 'Cost per unit. Autotask may ignore it if the API user cannot see costs.';

const SHARED_FIELDS: Properties = {
  name: { type: 'string', maxLength: 150, description: 'Name. Must not match an existing record of the same kind (any case, active or not).' },
  unitPrice: { type: 'number', description: 'Price per unit' },
  billingCodeID: { type: 'number', description: 'Billing code ID: an active recurring contract service code. Copy it from a similar service (autotask_get_service).' },
  isActive: { type: 'boolean', description: 'false switches it off, so it can no longer be added to contracts or quotes' },
  invoiceDescription: { type: 'string', maxLength: 1000, description: 'Text shown on invoices' },
  serviceLevelAgreementID: { type: 'number', description: 'SLA picklist ID' },
  sku: { type: 'string', maxLength: 50 },
  catalogNumberPartNumber: { type: 'string', maxLength: 50 },
  manufacturerServiceProvider: { type: 'string', maxLength: 100 },
  manufacturerServiceProviderProductNumber: { type: 'string', maxLength: 50 },
  internalID: { type: 'string', maxLength: 50 },
  externalID: { type: 'string', maxLength: 50 },
  url: { type: 'string', maxLength: 500 },
};

const SERVICE_FIELDS: Properties = {
  ...SHARED_FIELDS,
  description: { type: 'string', maxLength: 400 },
  unitCost: { type: 'number', description: COST },
  vendorCompanyID: { type: 'number', description: 'Company ID of the vendor' },
};

// A bundle's unitCost is worked out by Autotask from the services in it.
const BUNDLE_FIELDS: Properties = {
  ...SHARED_FIELDS,
  description: { type: 'string', maxLength: 200 },
  unitDiscount: { type: 'number', description: 'Discount amount per unit' },
  percentageDiscount: { type: 'number', description: 'Discount percentage' },
};

const PERIOD_TYPE = {
  type: 'number',
  description: 'Billing period picklist ID (for example monthly); autotask_get_field_info lists them. Cannot be changed later.',
};

interface Kind {
  entity: Entity;
  noun: string;
  idArg: 'serviceId' | 'serviceBundleId';
  fields: Properties;
  required: string[];
  contractEntity: string;
  contractField: string;
}

const SERVICE: Kind = {
  entity: 'Services', noun: 'service', idArg: 'serviceId', fields: SERVICE_FIELDS,
  required: ['name', 'unitPrice', 'periodType', 'billingCodeID'],
  contractEntity: 'ContractServices', contractField: 'serviceID',
};
const BUNDLE: Kind = {
  entity: 'ServiceBundles', noun: 'service bundle', idArg: 'serviceBundleId', fields: BUNDLE_FIELDS,
  required: ['name', 'periodType', 'billingCodeID'],
  contractEntity: 'ContractServiceBundles', contractField: 'serviceBundleID',
};

const PRICE_FIELDS = new Set(['unitPrice', 'unitCost', 'unitDiscount', 'percentageDiscount']);
/** Fields that hold the ID of another record or a picklist value. */
const ID_FIELDS = new Set(['billingCodeID', 'vendorCompanyID', 'serviceLevelAgreementID', 'periodType']);

const id = (description: string) => ({ type: 'number', description });
const SERVICE_ID = { serviceId: id('Service ID') };
const BUNDLE_ID = { serviceBundleId: id('Service bundle ID') };
/** Shown to the person who allows the call, who would otherwise see only an ID. */
const CURRENT_NAME = { currentName: { type: 'string', description: 'Its name as it is now. Must match, so the person approving sees what is changed.' } };
const ROW_ID = { bundleServiceId: id('ID of the row that puts the service in the bundle (from autotask_list_service_bundle_services), not the service ID') };

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const write = (title: string, destructiveHint: boolean, idempotentHint: boolean) =>
  ({ title, readOnlyHint: false, destructiveHint, idempotentHint, openWorldHint: true });

const tool = (
  name: string, description: string, properties: Properties, required: string[], annotations: NonNullable<McpTool['annotations']>
): McpTool => ({ name, description, annotations, inputSchema: { type: 'object', properties, required } });

const UPDATE_NOTES =
  'Send only the fields to change; fields given with their current value are left alone. Returns the old and new values and names any field Autotask did not apply. ' +
  'Autotask does not document whether a catalogue price change reaches contracts and quotes that already use it, so confirm price changes with the user first.';

export const CATALOG_TOOLS: McpTool[] = [
  tool(
    'autotask_check_service',
    'Read-only. Checks a service create or update without sending it, with the same arguments: give serviceId to check autotask_update_service, leave it out to check autotask_create_service. ' +
      'Returns canProceed, the problems that would stop it, the old and new values, and a warning on any price change.',
    { ...SERVICE_ID, ...CURRENT_NAME, ...SERVICE_FIELDS, periodType: PERIOD_TYPE }, [], READ
  ),
  tool(
    'autotask_create_service',
    'Create a recurring service in the Autotask catalogue (not a service call). Refused when a service with the same name exists. Services cannot be deleted through the API, only switched off.',
    { ...SERVICE_FIELDS, periodType: PERIOD_TYPE }, SERVICE.required, write('Create service', false, false)
  ),
  tool(
    'autotask_update_service',
    `Update a recurring service in the catalogue, or switch it off with isActive false. ${UPDATE_NOTES}`,
    { ...SERVICE_ID, ...CURRENT_NAME, ...SERVICE_FIELDS }, ['serviceId', 'currentName'], write('Update service', true, true)
  ),
  tool(
    'autotask_check_service_bundle',
    'Read-only. Checks a service bundle change without sending it. action says which: create, update, delete, add_service or remove_service (default: update when serviceBundleId is given, else create), ' +
      'with the arguments of that write. Returns canProceed, the problems that would stop it, the old and new values, and a warning on any price change.',
    {
      action: { type: 'string', enum: ['create', 'update', 'delete', 'add_service', 'remove_service'] },
      ...BUNDLE_ID, ...CURRENT_NAME, ...SERVICE_ID, ...ROW_ID, ...BUNDLE_FIELDS, periodType: PERIOD_TYPE,
    }, [], READ
  ),
  tool(
    'autotask_list_service_bundle_services',
    'List the services in a service bundle. Each row has the serviceID and the row id that autotask_remove_service_from_bundle needs.',
    BUNDLE_ID, ['serviceBundleId'], READ
  ),
  tool(
    'autotask_create_service_bundle',
    'Create a service bundle. Refused when a bundle with the same name exists. It starts empty: add services with autotask_add_service_to_bundle.',
    { ...BUNDLE_FIELDS, periodType: PERIOD_TYPE }, BUNDLE.required, write('Create service bundle', false, false)
  ),
  tool(
    'autotask_update_service_bundle',
    `Update a service bundle's own fields, or switch it off with isActive false. ${UPDATE_NOTES}`,
    { ...BUNDLE_ID, ...CURRENT_NAME, ...BUNDLE_FIELDS }, ['serviceBundleId', 'currentName'], write('Update service bundle', true, true)
  ),
  tool(
    'autotask_delete_service_bundle',
    '⚠ DESTRUCTIVE, cannot be undone. Deletes a service bundle; the services in it are kept. Refused when a contract uses the bundle: switch it off with isActive false instead. Confirm with the user first.',
    { ...BUNDLE_ID, ...CURRENT_NAME }, ['serviceBundleId', 'currentName'], write('Delete service bundle (cannot be undone)', true, false)
  ),
  tool(
    'autotask_add_service_to_bundle',
    'Add an existing service to a service bundle. A service can be in a bundle only once. Autotask may recalculate the bundle price.',
    { ...BUNDLE_ID, ...SERVICE_ID }, ['serviceBundleId', 'serviceId'], write('Add service to bundle', false, false)
  ),
  tool(
    'autotask_remove_service_from_bundle',
    '⚠ DESTRUCTIVE. Remove a service from a service bundle; the service itself is kept. Autotask may recalculate the bundle price.',
    { ...BUNDLE_ID, ...ROW_ID }, ['serviceBundleId', 'bundleServiceId'], write('Remove service from bundle', true, false)
  ),
];

export const CATALOG_TOOL_NAMES = CATALOG_TOOLS.map(t => t.name);

interface Change { field: string; from: unknown; to: unknown }

interface Plan {
  action: string;
  problems: string[];
  warnings: string[];
  /** Plain lines for a person to read: "unitPrice: 10 -> 12". */
  summary: string[];
  changes: Change[];
  existing: Row[];
  /** The record being changed, when there is one. */
  record: Row | null;
  /** Contract lines that use the record now. */
  contractLines: number | null;
  body: Row;
}

const newPlan = (action: string): Plan =>
  ({ action, problems: [], warnings: [], summary: [], changes: [], existing: [], record: null, contractLines: null, body: {} });

const collapse = (v: string): string => v.trim().replace(/\s+/g, ' ');
const nameKey = (v: unknown): string => (typeof v === 'string' ? collapse(v).toLowerCase() : '');
/** Autotask returns '' or leaves the field out when a text field is empty. */
const same = (a: unknown, b: unknown): boolean => (a ?? '') === (b ?? '');
const show = (v: unknown): string => (v === undefined || v === null || v === '' ? '(empty)' : String(v));
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

/** The write tools require currentName; a check without it still reports everything else. */
function checkCurrentName(plan: Plan, a: Row, noun: string): void {
  if (a.currentName !== undefined && nameKey(a.currentName) !== nameKey(plan.record?.name)) {
    plan.problems.push(`The ${noun} ${plan.record?.id} is named "${plan.record?.name}", not "${a.currentName}".`);
  }
}

function needName(a: Row): void {
  if (nameKey(a.currentName) === '') throw new Error('Nothing was changed. currentName is required: the name of the record as it is now.');
}

function needId(plan: Plan, a: Row, arg: string): number | null {
  if (isId(a[arg])) return a[arg];
  plan.problems.push(`${arg} is required and must be a positive integer (got ${JSON.stringify(a[arg])}).`);
  return null;
}

/** The record fields in `a`, checked against the schema. An argument the schema lacks is a problem, not dropped. */
function readFields(plan: Plan, fields: Properties, a: Row, ignore: string[]): Row {
  const out: Row = {};
  for (const [field, value] of Object.entries(a)) {
    if (value === undefined || ignore.includes(field)) continue;
    const spec = fields[field];
    if (!spec) {
      plan.problems.push(field === 'periodType' ? 'periodType cannot be changed after the record is created.' : `${field} is not a field this tool can set.`);
    } else if (spec.type === 'string') {
      if (typeof value !== 'string') { plan.problems.push(`${field} must be a string.`); continue; }
      const text = field === 'name' ? collapse(value) : value.trim();
      if (field === 'name' && text === '') plan.problems.push('name must not be empty.');
      else if (text.length > spec.maxLength) plan.problems.push(`${field} is ${text.length} characters; the limit is ${spec.maxLength}.`);
      else out[field] = text;
    } else if (spec.type === 'boolean') {
      if (typeof value !== 'boolean') plan.problems.push(`${field} must be true or false.`); else out[field] = value;
    } else if (ID_FIELDS.has(field)) {
      if (!isId(value)) plan.problems.push(`${field} must be a positive integer ID (got ${JSON.stringify(value)}).`); else out[field] = value;
    } else if (typeof value !== 'number' || !Number.isFinite(value)) {
      plan.problems.push(`${field} must be a number.`);
    } else out[field] = value;
  }
  return out;
}

async function checkDuplicateName(s: CatalogService, plan: Plan, kind: Kind, name: string, ownId?: number): Promise<void> {
  const rows = (await s.findCatalogItemsLike(kind.entity, name)).filter(r => r.id !== ownId && nameKey(r.name) === nameKey(name));
  for (const r of rows) {
    plan.existing.push({ id: r.id, name: r.name, isActive: r.isActive ?? null, unitPrice: r.unitPrice ?? null });
    plan.problems.push(`A ${kind.noun} named "${r.name}" already exists (ID ${r.id}${r.isActive === false ? ', switched off' : ''}).`);
  }
}

/** Billing code and picklist values, so a wrong ID is refused here and not by Autotask after approval. */
async function checkReferences(s: CatalogService, getFields: (e: string) => Promise<FieldInfo[]>, plan: Plan, kind: Kind, values: Row): Promise<void> {
  if (values.billingCodeID !== undefined) {
    const code = await s.getBillingCode(values.billingCodeID);
    if (!code) plan.problems.push(`Billing code ${values.billingCodeID} was not found.`);
    else if (code.isActive === false) plan.problems.push(`Billing code ${values.billingCodeID} "${code.name}" is not active.`);
    else if (typeof code.useType === 'number' && code.useType !== 5) {
      plan.warnings.push(`Billing code ${values.billingCodeID} "${code.name}" is not a recurring contract service code, so Autotask may refuse it.`);
    }
  }
  const picklists = ['periodType', 'serviceLevelAgreementID'].filter(f => values[f] !== undefined);
  if (picklists.length === 0) return;
  const fields = await getFields(kind.entity);
  for (const f of picklists) {
    const options = (fields.find(x => x.name === f)?.picklistValues ?? []).filter(o => o.isActive !== false);
    if (options.length > 0 && !options.some(o => String(o.value) === String(values[f]))) {
      plan.problems.push(`${f} ${values[f]} is not valid. Use one of: ${options.map(o => `${o.value} (${o.label})`).join(', ')}.`);
    }
  }
}

const contractLines = (s: CatalogService, kind: Kind, recordId: number): Promise<number> =>
  s.countEntity(kind.contractEntity, [{ op: 'eq', field: kind.contractField, value: recordId }]);

export function catalogHandlers(
  s: CatalogService, getFields: (entity: string) => Promise<FieldInfo[]>
): Array<[string, (a: any) => Promise<Result>]> {
  const read = (kind: Kind, recordId: number): Promise<Row | null> =>
    kind === SERVICE ? s.getService(recordId) : s.getServiceBundle(recordId);

  async function planCreate(kind: Kind, a: Row): Promise<Plan> {
    const plan = newPlan('create');
    const body = readFields(plan, { ...kind.fields, periodType: PERIOD_TYPE }, a, ['action']);
    for (const f of kind.required) if (a[f] === undefined) plan.problems.push(`${f} is required.`);
    if (plan.problems.length > 0) return plan;
    await checkDuplicateName(s, plan, kind, body.name);
    await checkReferences(s, getFields, plan, kind, body);
    plan.body = { isActive: true, ...body };
    for (const [f, v] of Object.entries(plan.body)) {
      if (v === '') { delete plan.body[f]; continue; }
      plan.changes.push({ field: f, from: null, to: v });
      plan.summary.push(`${f}: ${show(v)}`);
    }
    return plan;
  }

  async function planUpdate(kind: Kind, a: Row): Promise<Plan> {
    const plan = newPlan('update');
    const recordId = needId(plan, a, kind.idArg);
    const wanted = readFields(plan, kind.fields, a, ['action', 'currentName', kind.idArg]);
    if (recordId === null || plan.problems.length > 0) return plan;
    const record = await read(kind, recordId);
    if (!record) { plan.problems.push(`The ${kind.noun} ${recordId} was not found.`); return plan; }
    plan.record = record;
    checkCurrentName(plan, a, kind.noun);
    const n = plan.contractLines = await contractLines(s, kind, recordId);
    for (const [f, v] of Object.entries(wanted)) {
      if (same(record[f], v)) continue;
      plan.body[f] = v;
      plan.changes.push({ field: f, from: record[f] ?? null, to: v });
      plan.summary.push(`${f}: ${show(record[f])} -> ${show(v)}`);
    }
    if (plan.changes.length === 0) {
      plan.problems.push(`Nothing to change: ${kind.noun} ${recordId} "${record.name}" already has these values.`);
      return plan;
    }
    if (typeof plan.body.name === 'string') await checkDuplicateName(s, plan, kind, plan.body.name, recordId);
    await checkReferences(s, getFields, plan, kind, plan.body);
    const priced = plan.changes.filter(c => PRICE_FIELDS.has(c.field));
    if (priced.length > 0 || plan.body.isActive === false) {
      const used = n === 0 ? 'No contract lines use it now' : `${n} contract line${n === 1 ? ' uses' : 's use'} it now`;
      if (priced.length > 0) {
        plan.warnings.push(`PRICE CHANGE (${priced.map(c => c.field).join(', ')}). ${used}. Autotask does not document whether a catalogue price change reaches existing contracts and quotes, so check them afterwards.`);
      }
      if (plan.body.isActive === false) plan.warnings.push(`This switches the ${kind.noun} off. ${used}.`);
    }
    return plan;
  }

  async function loadBundle(plan: Plan, a: Row): Promise<number | null> {
    const bundleId = needId(plan, a, 'serviceBundleId');
    if (bundleId === null) return null;
    plan.record = await s.getServiceBundle(bundleId);
    if (!plan.record) {
      plan.problems.push(`The service bundle ${bundleId} was not found.`);
      return null;
    }
    checkCurrentName(plan, a, BUNDLE.noun);
    plan.contractLines = await contractLines(s, BUNDLE, bundleId);
    return bundleId;
  }

  async function planDelete(a: Row): Promise<Plan> {
    const plan = newPlan('delete');
    const bundleId = await loadBundle(plan, a);
    if (bundleId === null) return plan;
    const n = plan.contractLines ?? 0;
    if (n > 0) plan.problems.push(`${n} contract line${n === 1 ? ' uses' : 's use'} service bundle ${bundleId}. Switch it off with isActive false instead.`);
    plan.summary.push(`Delete service bundle ${bundleId} "${plan.record!.name}"`);
    plan.warnings.push('This cannot be undone. The services in the bundle are kept.');
    return plan;
  }

  async function planMember(a: Row, action: 'add_service' | 'remove_service'): Promise<Plan> {
    const plan = newPlan(action);
    const other = needId(plan, a, action === 'add_service' ? 'serviceId' : 'bundleServiceId');
    const bundleId = await loadBundle(plan, a);
    if (bundleId === null || other === null) return plan;
    const rows = await s.listServiceBundleServices(bundleId);
    let serviceId = other;
    if (action === 'add_service') {
      if (rows.some(r => r.serviceID === other)) plan.problems.push(`Service ${other} is already in bundle ${bundleId}.`);
    } else {
      const row = rows.find(r => r.id === other);
      if (!row) {
        plan.problems.push(`Bundle ${bundleId} has no row ${other}. Use the row id from autotask_list_service_bundle_services.`);
        return plan;
      }
      serviceId = row.serviceID;
    }
    const service = await s.getService(serviceId);
    if (!service && action === 'add_service') plan.problems.push(`The service ${serviceId} was not found.`);
    else if (action === 'add_service' && service.isActive === false) plan.problems.push(`Service ${serviceId} "${service.name}" is switched off.`);
    const verb = action === 'add_service' ? 'Add' : 'Remove';
    plan.summary.push(`${verb} service ${serviceId} "${service?.name ?? 'unknown'}" ${action === 'add_service' ? 'to' : 'from'} bundle ${bundleId} "${plan.record!.name}"`);
    plan.warnings.push(`PRICE: Autotask may recalculate the bundle price (now ${show(plan.record!.unitPrice)}).`);
    return plan;
  }

  const planBundle = (a: Row): Promise<Plan> => {
    const action = a.action ?? (a.serviceBundleId === undefined ? 'create' : 'update');
    switch (action) {
      case 'create': return planCreate(BUNDLE, a);
      case 'update': return planUpdate(BUNDLE, a);
      case 'delete': return planDelete(a);
      case 'add_service':
      case 'remove_service': return planMember(a, action);
      default: throw new Error(`action must be create, update, delete, add_service or remove_service (got ${JSON.stringify(action)}).`);
    }
  };

  const report = (plan: Plan): Result => {
    const canProceed = plan.problems.length === 0;
    return {
      result: {
        canProceed, action: plan.action, problems: plan.problems, warnings: plan.warnings, summary: plan.summary,
        changes: plan.changes, existing: plan.existing,
        // As it is now, so an approval step can show it beside the requested values.
        record: plan.record && {
          id: plan.record.id, name: plan.record.name, isActive: plan.record.isActive ?? null,
          unitPrice: plan.record.unitPrice ?? null, unitCost: plan.record.unitCost ?? null, contractLines: plan.contractLines,
        },
      },
      message: canProceed
        ? `This ${plan.action} would be sent. Nothing was changed. ${plan.warnings.join(' ')}`.trim()
        : `This ${plan.action} would not be sent: ${plan.problems.join(' ')}`,
    };
  };

  /** Run the plan, refuse on a problem, then send. */
  const apply = async <T>(planning: Promise<Plan>, send: (plan: Plan) => Promise<T>): Promise<{ plan: Plan; sent: T }> => {
    const plan = await planning;
    if (plan.problems.length > 0) throw new Error(`Nothing was changed. ${plan.problems.join(' ')}`);
    try {
      return { plan, sent: await send(plan) };
    } catch (e) {
      if (e instanceof AutotaskRateLimitError) throw e;
      const status = (e as { status?: unknown }).status;
      const hint = typeof status === 'number' && status < 500
        ? "The API user's security level needs rights to change the service catalogue."
        : 'It is not known whether Autotask saved it: look the record up before trying again.';
      const wrapped = new Error(`${e instanceof Error ? e.message : String(e)} - ${hint}`) as Error & { status?: number };
      if (typeof status === 'number') wrapped.status = status;
      throw wrapped;
    }
  };

  const create = (kind: Kind) => async (a: Row): Promise<Result> => {
    const { plan, sent } = await apply(planCreate(kind, a), p => s.createCatalogItem(kind.entity, p.body));
    return {
      result: { created: true, id: sent, ...plan.body, warnings: plan.warnings },
      message: `Created ${kind.noun} ${sent} "${plan.body.name}".`,
    };
  };

  const update = (kind: Kind) => async (a: Row): Promise<Result> => {
    needName(a);
    const { plan } = await apply(planUpdate(kind, a), p => s.updateCatalogItem(kind.entity, p.record!.id, p.body));
    const recordId = plan.record!.id;
    const done = `Updated ${kind.noun} ${recordId} "${plan.record!.name}": ${plan.summary.join(', ')}.`;
    // The update is saved by now, so a failed read-back is reported, never thrown.
    let after: Row | null = null;
    let readError = 'the record was not returned';
    try { after = await read(kind, recordId); } catch (e) { readError = e instanceof Error ? e.message : String(e); }
    if (!after) {
      return {
        result: { updated: true, verified: false, id: recordId, changes: plan.changes, warnings: plan.warnings },
        message: `${done} It could not be read back to confirm (${readError}).`,
      };
    }
    const notApplied = plan.changes.filter(c => !same(after![c.field], c.to)).map(c => ({ field: c.field, requested: c.to, actual: after![c.field] ?? null }));
    return {
      result: { updated: true, verified: notApplied.length === 0, id: recordId, changes: plan.changes, notApplied, warnings: plan.warnings },
      message: notApplied.length === 0 ? done : `${done} Autotask did NOT apply: ${notApplied.map(n => n.field).join(', ')}.`,
    };
  };

  return [
    ['autotask_check_service', async a => report(await (a.serviceId === undefined ? planCreate(SERVICE, a) : planUpdate(SERVICE, a)))],
    ['autotask_create_service', create(SERVICE)],
    ['autotask_update_service', update(SERVICE)],
    ['autotask_check_service_bundle', async a => report(await planBundle(a))],
    ['autotask_list_service_bundle_services', async a => {
      if (!isId(a.serviceBundleId)) throw new Error('serviceBundleId is required and must be a positive integer.');
      const rows = await s.listServiceBundleServices(a.serviceBundleId);
      return { result: rows, message: `Found ${rows.length} services in bundle ${a.serviceBundleId}` };
    }],
    ['autotask_create_service_bundle', create(BUNDLE)],
    ['autotask_update_service_bundle', update(BUNDLE)],
    ['autotask_delete_service_bundle', async a => {
      needName(a);
      const { plan } = await apply(planDelete(a), p => s.deleteServiceBundle(p.record!.id));
      return { result: { deleted: true, id: plan.record!.id }, message: `Deleted service bundle ${plan.record!.id} "${plan.record!.name}".` };
    }],
    ['autotask_add_service_to_bundle', async a => {
      const { plan, sent } = await apply(planMember(a, 'add_service'), () => s.addServiceToBundle(a.serviceBundleId, a.serviceId));
      return { result: { added: true, bundleServiceId: sent, serviceBundleId: a.serviceBundleId, serviceId: a.serviceId }, message: `Done: ${plan.summary[0]}.` };
    }],
    ['autotask_remove_service_from_bundle', async a => {
      const { plan } = await apply(planMember(a, 'remove_service'), () => s.removeServiceFromBundle(a.serviceBundleId, a.bundleServiceId));
      return { result: { removed: true, serviceBundleId: a.serviceBundleId, bundleServiceId: a.bundleServiceId }, message: `Done: ${plan.summary[0]}.` };
    }],
  ];
}
