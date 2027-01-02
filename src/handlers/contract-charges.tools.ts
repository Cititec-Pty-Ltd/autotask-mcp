// Contract charges: list, check, add (one or several), change and delete. The read-only check runs
// the same plan as the writes, so a caller or an approval step sees the same refusals first.
//
// A new charge names its client as well as its contract: the two must agree, and a person approving
// it can read who is charged. Whatever is left out is filled in from the contract's latest charge with
// the same name, so a monthly charge needs only the date and the amount.

import type { McpTool } from './tool.handler.js';
import { AutotaskRateLimitError } from '../services/autotask-http.js';

type Row = Record<string, any>;
type Result = { result: any; message: string };
type Filter = Array<{ op: string; field: string; value: any }>;

/** The service calls these tools need. */
export interface ContractChargeService {
  queryEntity(entity: string, filter: Filter, opts: { maxRecords: number; includeFields?: string[] | undefined }): Promise<any[]>;
  createContractCharge(contractId: number, body: Row): Promise<number>;
  updateContractCharge(contractId: number, chargeId: number, changes: Row): Promise<void>;
  deleteContractCharge(contractId: number, chargeId: number): Promise<void>;
}

const MAX_CHARGES = 25;
const MAX_ROWS = 2000;
/** How far back a charge with the same name is looked for. */
const LOOK_BACK_DAYS = 400;

const MONEY = {
  unitPrice: { type: 'number', description: 'Price per unit charged to the client, before tax' },
  unitCost: { type: 'number', description: 'Cost per unit to us' },
  unitQuantity: { type: 'number', description: 'Quantity' },
};
const DETAIL = {
  description: { type: 'string', maxLength: 2000 },
  notes: { type: 'string', maxLength: 2000 },
  isBillableToCompany: { type: 'boolean', description: 'false records the charge without billing it' },
  billingCodeID: { type: 'number', description: 'Material code ID' },
  productID: { type: 'number', description: 'Product ID' },
};
const DATE = { type: 'string', description: 'Date purchased, YYYY-MM-DD' };
const NAME = { type: 'string', maxLength: 100, description: 'Charge name, e.g. "Call Charges"' };
const CHARGE_ID = { type: 'number', description: 'Contract charge ID (from autotask_list_contract_charges)' };
const COMPANY = { type: 'string', description: "The client's company name as Autotask has it. Must match the contract's company." };

const CREATE_PROPERTIES = {
  charges: {
    type: 'array', minItems: 1, maxItems: MAX_CHARGES,
    description:
      'The charges to add. Anything left out (description, product, material code, billable, cost, quantity) is copied from the latest charge ' +
      'with the same name on that contract; a cost that equalled the price there follows the new price.',
    items: {
      type: 'object',
      properties: {
        companyName: COMPANY, contractID: { type: 'number', description: 'Contract ID' }, name: NAME, datePurchased: DATE, ...MONEY, ...DETAIL,
        allowDuplicate: { type: 'boolean', description: 'true adds it although the contract has a charge with this name in the same month. Only when the person asked for a second one.' },
      },
      required: ['companyName', 'contractID', 'name', 'datePurchased', 'unitPrice'],
    },
  },
  totalAmount: { type: 'number', description: 'Price times quantity of all the charges added up. Must match, so a mistyped amount is caught.' },
};
const CHANGE_PROPERTIES = { chargeId: CHARGE_ID, companyName: COMPANY, name: NAME, datePurchased: DATE, ...MONEY, ...DETAIL };

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const write = (title: string, destructiveHint: boolean, idempotentHint: boolean) =>
  ({ title, readOnlyHint: false, destructiveHint, idempotentHint, openWorldHint: true });

export const CONTRACT_CHARGE_TOOLS: McpTool[] = [
  {
    name: 'autotask_list_contract_charges',
    description: 'List contract charges (one-off amounts billed on a contract) by contract, month range, name or billed state, newest first.',
    annotations: READ,
    inputSchema: {
      type: 'object',
      properties: {
        contractID: { type: 'number', description: 'Only this contract' },
        name: { type: 'string', description: 'Words in the charge name' },
        purchasedAfter: { type: 'string', description: 'On or after this date, YYYY-MM-DD' },
        purchasedBefore: { type: 'string', description: 'On or before this date, YYYY-MM-DD' },
        isBilled: { type: 'boolean' },
        pageSize: { type: 'number', description: 'Charges to return (default 50, max 200)', minimum: 1, maximum: 200 },
      },
      required: [],
    },
  },
  {
    name: 'autotask_check_contract_charges',
    description:
      'Read-only. Checks adding, changing or deleting contract charges without doing it, with the same arguments. action says which: create, update or delete ' +
      '(default: create when charges is given, else update). Returns canProceed, the problems that would stop it, warnings, and each charge as it would be saved.',
    annotations: READ,
    inputSchema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['create', 'update', 'delete'] }, ...CREATE_PROPERTIES, ...CHANGE_PROPERTIES },
      required: [],
    },
  },
  {
    name: 'autotask_create_contract_charges',
    description:
      `Add 1 to ${MAX_CHARGES} charges to contracts; they are billed to the clients. Every charge is checked before any is sent: client and contract must match, ` +
      'and a contract that already has a charge with the same name in that month is refused. Run autotask_check_contract_charges first and show the person every charge and the total.',
    annotations: write('Add contract charges', false, false),
    inputSchema: { type: 'object', properties: CREATE_PROPERTIES, required: ['charges', 'totalAmount'] },
  },
  {
    name: 'autotask_update_contract_charge',
    description: 'Change a contract charge that has not been billed yet. Send only the fields to change.',
    annotations: write('Change contract charge', true, true),
    inputSchema: { type: 'object', properties: CHANGE_PROPERTIES, required: ['chargeId', 'companyName'] },
  },
  {
    name: 'autotask_delete_contract_charge',
    description: '⚠ DESTRUCTIVE, cannot be undone. Delete a contract charge that has not been billed yet. Confirm with the user first.',
    annotations: { title: 'Delete contract charge (cannot be undone)', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    inputSchema: { type: 'object', properties: { chargeId: CHARGE_ID, companyName: COMPANY }, required: ['chargeId', 'companyName'] },
  },
];
export const CONTRACT_CHARGE_TOOL_NAMES = CONTRACT_CHARGE_TOOLS.map(t => t.name);

const key = (v: unknown): string => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toLowerCase() : '');
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;
const day = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 10) : '');
const money = (n: number): string => `$${n.toFixed(2)}`;
const cents = (n: number): number => Math.round(n * 100);
const auDate = (iso: string): string => iso.split('-').reverse().join('/');
const addDays = (iso: string, days: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** A real calendar date: 2026-02-30 is refused, not moved to March. */
function isDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}

const FIELDS: Record<string, { type: string; maxLength?: number }> = { name: NAME, datePurchased: DATE, ...MONEY, ...DETAIL };

/** The charge fields in `a`, checked. An argument that is not a charge field is a problem, not dropped. */
function readFields(a: Row, ignore: string[], problems: string[], where: string): Row {
  const out: Row = {};
  for (const [f, v] of Object.entries(a)) {
    if (v === undefined || ignore.includes(f)) continue;
    const spec = FIELDS[f];
    if (!spec) problems.push(`${where}${f} is not a field this tool can set.`);
    else if (f === 'datePurchased') {
      if (isDate(v)) out[f] = v; else problems.push(`${where}datePurchased must be a real date as YYYY-MM-DD (got ${JSON.stringify(v)}).`);
    } else if (f === 'billingCodeID' || f === 'productID') {
      if (isId(v)) out[f] = v; else problems.push(`${where}${f} must be a positive integer ID.`);
    } else if (typeof v !== spec.type || (spec.type === 'number' && !Number.isFinite(v))) {
      problems.push(`${where}${f} must be a ${spec.type}.`);
    } else if (spec.type === 'string') {
      const text = f === 'name' ? v.trim().replace(/\s+/g, ' ') : v.trim();
      if (f === 'name' && !text) problems.push(`${where}name must not be empty.`);
      else if (text.length > spec.maxLength!) problems.push(`${where}${f} is longer than ${spec.maxLength} characters.`);
      else out[f] = text;
    } else if (f === 'unitQuantity' && v <= 0) problems.push(`${where}unitQuantity must be more than 0.`);
    else out[f] = v;
  }
  return out;
}

interface Planned { company: string; contract: string; contractID: number; body: Row; copiedFrom: number | null }
interface CreatePlan { problems: string[]; warnings: string[]; charges: Planned[]; total: number }
interface ChangePlan { problems: string[]; warnings: string[]; charge: Row | null; changes: Array<{ field: string; from: unknown; to: unknown }>; body: Row; contractID: number }

const line = (c: Planned): string =>
  `${c.company}: ${c.body.name} ${auDate(day(c.body.datePurchased))}, ${c.body.unitQuantity} x ${money(c.body.unitPrice)} (${c.contract})`;

export function contractChargeHandlers(s: ContractChargeService): Array<[string, (a: any) => Promise<Result>]> {
  const byId = async (entity: string, ids: number[], includeFields: string[]): Promise<Map<number, Row>> => {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return new Map();
    const rows = await s.queryEntity(entity, [{ op: 'in', field: 'id', value: wanted }], { maxRecords: 500, includeFields: ['id', ...includeFields] });
    return new Map(rows.map(r => [r.id, r]));
  };
  const contractsOf = async (ids: number[]) => {
    const contracts = await byId('Contracts', ids, ['contractName', 'companyID', 'status', 'startDate', 'endDate']);
    const companies = await byId('Companies', [...contracts.values()].map(c => c.companyID), ['companyName']);
    return { contracts, companies };
  };

  async function checkCodes(coded: Array<{ where: string; id: number; copied: boolean }>, problems: string[]): Promise<void> {
    const codes = await byId('BillingCodes', coded.map(c => c.id), ['name', 'isActive']);
    for (const { where, id, copied } of coded) {
      const code = codes.get(id);
      const which = `${where}billing code ${id}${code ? ` "${code.name}"` : ''}${copied ? ', copied from the last charge,' : ''}`;
      if (!code) problems.push(`${which} was not found.`);
      else if (code.isActive === false) problems.push(`${which} is not active. Give another billingCodeID.`);
    }
  }

  async function planCreate(a: Row): Promise<CreatePlan> {
    const plan: CreatePlan = { problems: [], warnings: [], charges: [], total: 0 };
    const { problems, warnings } = plan;
    for (const f of Object.keys(a)) if (!['action', 'charges', 'totalAmount'].includes(f)) problems.push(`${f} goes inside each item of charges.`);
    if (!Array.isArray(a.charges) || a.charges.length === 0 || a.charges.length > MAX_CHARGES) {
      problems.push(`charges must be a list of 1 to ${MAX_CHARGES} charges.`);
      return plan;
    }
    if (typeof a.totalAmount !== 'number' || !Number.isFinite(a.totalAmount)) problems.push('totalAmount is required: the sum of price times quantity.');
    const rows = a.charges.map((raw: unknown, i: number) => {
      const where = `Charge ${i + 1}: `;
      const c: Row = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Row : {};
      const fields = readFields(c, ['companyName', 'contractID', 'allowDuplicate'], problems, where);
      if (!isId(c.contractID)) problems.push(`${where}contractID must be a positive integer.`);
      if (key(c.companyName) === '') problems.push(`${where}companyName is required.`);
      for (const f of ['name', 'datePurchased', 'unitPrice']) if (c[f] === undefined) problems.push(`${where}${f} is required.`);
      if (c.allowDuplicate !== undefined && typeof c.allowDuplicate !== 'boolean') problems.push(`${where}allowDuplicate must be true or false.`);
      return { where, c, fields };
    });
    if (problems.length > 0) return plan;

    const ids = [...new Set<number>(rows.map((r: { c: Row }) => r.c.contractID))];
    const first = rows.map((r: { fields: Row }) => r.fields.datePurchased as string).sort()[0];
    const [{ contracts, companies }, past] = await Promise.all([
      contractsOf(ids),
      s.queryEntity('ContractCharges', [
        { op: 'in', field: 'contractID', value: ids },
        { op: 'gte', field: 'datePurchased', value: `${addDays(first, -LOOK_BACK_DAYS)}T00:00:00Z` },
      ], { maxRecords: MAX_ROWS }),
    ]);
    // A cut-off list could hide the charge that makes this one a duplicate.
    if (past.length >= MAX_ROWS) { problems.push('These contracts have too many charges to check for duplicates at once. Send fewer contracts.'); return plan; }

    const added: Array<{ contractID: number; name: string; month: string }> = [];
    const coded: Array<{ where: string; id: number; copied: boolean }> = [];
    for (const { where, c, fields } of rows as Array<{ where: string; c: Row; fields: Row }>) {
      const contract = contracts.get(c.contractID);
      if (!contract) { problems.push(`${where}contract ${c.contractID} was not found.`); continue; }
      const company = companies.get(contract.companyID)?.companyName;
      if (key(company) !== key(c.companyName)) {
        problems.push(`${where}contract ${c.contractID} "${contract.contractName}" belongs to "${company ?? 'an unknown company'}", not "${c.companyName}".`);
        continue;
      }
      const month = fields.datePurchased.slice(0, 7);
      const sameName = past.filter(p => p.contractID === c.contractID && key(p.name) === key(fields.name));
      const inMonth = sameName.filter(p => day(p.datePurchased).startsWith(month));
      const twice = added.some(x => x.contractID === c.contractID && x.name === key(fields.name) && x.month === month);
      if (inMonth.length > 0 || twice) {
        const what = inMonth.length > 0
          ? `already has "${inMonth[0].name}" in that month (charge ${inMonth[0].id}, ${auDate(day(inMonth[0].datePurchased))}, ${money(inMonth[0].unitPrice ?? 0)})`
          : 'is listed twice with this name and month';
        if (c.allowDuplicate === true) warnings.push(`${where}${company} ${what}. It will be added as well.`);
        else { problems.push(`${where}${company} ${what}.`); continue; }
      }
      added.push({ contractID: c.contractID, name: key(fields.name), month });

      // The latest one dated up to this charge; else the latest of all.
      const sorted = [...sameName].sort((x, y) => day(y.datePurchased).localeCompare(day(x.datePurchased)) || y.id - x.id);
      const last = sorted.find(p => day(p.datePurchased) <= fields.datePurchased) ?? sorted[0];
      const body: Row = { contractID: c.contractID, chargeType: last?.chargeType ?? 1, unitQuantity: last?.unitQuantity ?? 1, isBillableToCompany: last?.isBillableToCompany ?? true };
      for (const f of ['description', 'billingCodeID', 'productID']) if (last?.[f] !== undefined && last[f] !== null && last[f] !== '') body[f] = last[f];
      if (last && typeof last.unitCost === 'number') body.unitCost = last.unitCost === last.unitPrice ? fields.unitPrice : last.unitCost;
      Object.assign(body, fields, { datePurchased: `${fields.datePurchased}T00:00:00Z` });
      for (const f of ['description', 'notes']) if (body[f] === '') delete body[f];

      if (body.billingCodeID === undefined) problems.push(`${where}there is no earlier "${fields.name}" charge on this contract to copy from, so give billingCodeID (the material code).`);
      else coded.push({ where, id: body.billingCodeID, copied: fields.billingCodeID === undefined });
      if (body.unitCost === undefined) warnings.push(`${where}no unitCost was given, so the cost is saved as Autotask's default.`);
      if (contract.status === 0) warnings.push(`${where}the contract is inactive.`);
      const d = fields.datePurchased;
      if ((contract.startDate && d < day(contract.startDate)) || (contract.endDate && d > day(contract.endDate))) {
        warnings.push(`${where}${auDate(d)} is outside the contract's dates (${auDate(day(contract.startDate))} to ${auDate(day(contract.endDate))}).`);
      }
      plan.charges.push({ company, contract: contract.contractName, contractID: c.contractID, body, copiedFrom: last?.id ?? null });
    }
    // Copied codes too: one may have been switched off since the last charge.
    await checkCodes(coded, problems);
    plan.total = plan.charges.reduce((sum, c) => sum + cents(c.body.unitPrice * c.body.unitQuantity), 0) / 100;
    if (problems.length === 0 && cents(a.totalAmount) !== cents(plan.total)) {
      problems.push(`totalAmount is ${money(a.totalAmount)}, but the charges add up to ${money(plan.total)}.`);
    }
    return plan;
  }

  async function planChange(a: Row, remove: boolean): Promise<ChangePlan> {
    const plan: ChangePlan = { problems: [], warnings: [], charge: null, changes: [], body: {}, contractID: 0 };
    const { problems } = plan;
    const fields = readFields(a, ['action', 'chargeId', 'companyName'], problems, '');
    if (!isId(a.chargeId)) problems.push('chargeId is required and must be a positive integer.');
    if (problems.length > 0) return plan;
    const [charge] = await s.queryEntity('ContractCharges', [{ op: 'eq', field: 'id', value: a.chargeId }], { maxRecords: 1 });
    if (!charge) { problems.push(`Contract charge ${a.chargeId} was not found.`); return plan; }
    const { contracts, companies } = await contractsOf([charge.contractID]);
    const contract = contracts.get(charge.contractID);
    const company = contract ? companies.get(contract.companyID)?.companyName : undefined;
    plan.contractID = charge.contractID;
    plan.charge = {
      id: charge.id, company: company ?? null, contractID: charge.contractID, contract: contract?.contractName ?? null, name: charge.name,
      datePurchased: day(charge.datePurchased), unitPrice: charge.unitPrice ?? null, unitCost: charge.unitCost ?? null,
      unitQuantity: charge.unitQuantity ?? null, isBilled: charge.isBilled === true,
    };
    if (a.companyName === undefined) problems.push('companyName is required.');
    else if (key(company) !== key(a.companyName)) problems.push(`Charge ${charge.id} belongs to "${company ?? 'an unknown company'}", not "${a.companyName}".`);
    if (charge.isBilled === true) problems.push(`Charge ${charge.id} "${charge.name}" has been billed, so it can't be ${remove ? 'deleted' : 'changed'} here.`);
    if (remove) return plan;
    for (const [f, v] of Object.entries(fields)) {
      const old = f === 'datePurchased' ? day(charge[f]) : charge[f] ?? null;
      if ((old ?? '') === v) continue;
      plan.changes.push({ field: f, from: old, to: v });
      plan.body[f] = f === 'datePurchased' ? `${v}T00:00:00Z` : v;
    }
    if (isId(plan.body.billingCodeID)) await checkCodes([{ where: '', id: plan.body.billingCodeID, copied: false }], problems);
    if (plan.changes.length === 0) problems.push('Nothing to change: the charge already has these values.');
    return plan;
  }

  const status = (e: unknown): number | undefined => {
    const v = (e as { status?: unknown } | null)?.status;
    return typeof v === 'number' ? v : undefined;
  };
  /** A 4xx or a local rate limit means Autotask did not save it; anything else leaves that unknown. */
  const refused = (e: unknown): boolean => e instanceof AutotaskRateLimitError || ((status(e) ?? 500) >= 400 && (status(e) ?? 500) < 500);
  const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));
  const sendOne = async (send: () => Promise<void>): Promise<void> => {
    try { await send(); } catch (e) {
      if (refused(e)) throw e;
      throw new Error(`${text(e)} - It is not known whether Autotask saved it: list the contract's charges before trying again.`, { cause: e });
    }
  };

  return [
    ['autotask_list_contract_charges', async a => {
      const filter: Filter = [];
      if (a.contractID !== undefined) filter.push({ op: 'eq', field: 'contractID', value: a.contractID });
      if (typeof a.name === 'string' && a.name.trim()) filter.push({ op: 'contains', field: 'name', value: a.name.trim() });
      if (a.isBilled !== undefined) filter.push({ op: 'eq', field: 'isBilled', value: a.isBilled });
      for (const [arg, op, time] of [['purchasedAfter', 'gte', '00:00:00'], ['purchasedBefore', 'lte', '23:59:59']] as const) {
        if (a[arg] === undefined) continue;
        if (!isDate(a[arg])) throw new Error(`${arg} must be a real date as YYYY-MM-DD.`);
        filter.push({ op, field: 'datePurchased', value: `${a[arg]}T${time}Z` });
      }
      if (filter.length === 0) throw new Error('Give at least one of contractID, name, purchasedAfter, purchasedBefore or isBilled.');
      const found = await s.queryEntity('ContractCharges', filter, { maxRecords: MAX_ROWS });
      found.sort((x, y) => day(y.datePurchased).localeCompare(day(x.datePurchased)) || y.id - x.id);
      const shown = found.slice(0, Math.min(Math.max(Number(a.pageSize) || 50, 1), 200));
      const { contracts, companies } = await contractsOf([...new Set(shown.map(c => c.contractID as number))]);
      const rows = shown.map(c => {
        const contract = contracts.get(c.contractID);
        return {
          id: c.id, company: contract ? companies.get(contract.companyID)?.companyName ?? null : null, contractID: c.contractID, contract: contract?.contractName ?? null,
          name: c.name, description: c.description ?? null, datePurchased: day(c.datePurchased), unitQuantity: c.unitQuantity, unitCost: c.unitCost ?? null,
          unitPrice: c.unitPrice ?? null, billableAmount: c.billableAmount ?? null, billingCodeID: c.billingCodeID ?? null,
          isBillableToCompany: c.isBillableToCompany, isBilled: c.isBilled,
        };
      });
      const more = found.length >= MAX_ROWS ? ` Only the first ${MAX_ROWS} matches were read, so newer ones may be missing: narrow the search.`
        : found.length > rows.length ? ` ${found.length} match; raise pageSize or narrow the search for the rest.` : '';
      return { result: rows, message: `Found ${rows.length} contract charges.${more}` };
    }],

    ['autotask_check_contract_charges', async a => {
      const action = a.action ?? (a.charges !== undefined ? 'create' : 'update');
      if (!['create', 'update', 'delete'].includes(action)) throw new Error('action must be create, update or delete.');
      if (action === 'create') {
        const p = await planCreate(a);
        const ok = p.problems.length === 0;
        return {
          result: {
            canProceed: ok, action, problems: p.problems, warnings: p.warnings, totalAmount: p.total, summary: p.charges.map(line),
            charges: p.charges.map(c => ({ company: c.company, contract: c.contract, ...c.body, copiedFromChargeId: c.copiedFrom })),
          },
          message: ok ? `${p.charges.length} charges, ${money(p.total)} in total, would be added. Nothing was added.` : `These charges would not be added: ${p.problems.join(' ')}`,
        };
      }
      const p = await planChange(a, action === 'delete');
      const ok = p.problems.length === 0;
      return {
        result: { canProceed: ok, action, problems: p.problems, warnings: p.warnings, charge: p.charge, changes: p.changes },
        message: ok ? `This ${action} would be sent. Nothing was changed.` : `This ${action} would not be sent: ${p.problems.join(' ')}`,
      };
    }],

    ['autotask_create_contract_charges', async a => {
      const p = await planCreate(a);
      if (p.problems.length > 0) throw new Error(`No charge was added. ${p.problems.join(' ')}`);
      const added: Array<{ id: number; charge: string }> = [];
      for (const [i, c] of p.charges.entries()) {
        try {
          added.push({ id: await s.createContractCharge(c.contractID, c.body), charge: line(c) });
        } catch (e) {
          const known = refused(e);
          // Nothing saved at all is an ordinary error. Once one is saved (or may be), an error would
          // read as "nothing happened" and the whole list would be sent, and billed, again.
          if (i === 0 && known) throw e;
          return {
            result: { complete: false, added, failed: { charge: line(c), error: text(e), maybeSaved: !known }, notSent: p.charges.slice(i + 1).map(line) },
            message:
              `STOPPED PART WAY: ${added.length} of ${p.charges.length} charges were added. Failed: ${line(c)} (${text(e)}).` +
              `${known ? '' : ' It is not known whether that one was saved.'} Do NOT send the whole list again: list the charges, then send only the missing ones.`,
          };
        }
      }
      return { result: { complete: true, added, totalAmount: p.total, warnings: p.warnings }, message: `Added ${added.length} contract charge${added.length === 1 ? '' : 's'}, ${money(p.total)} in total.` };
    }],

    ['autotask_update_contract_charge', async a => {
      const p = await planChange(a, false);
      if (p.problems.length > 0) throw new Error(`Nothing was changed. ${p.problems.join(' ')}`);
      await sendOne(() => s.updateContractCharge(p.contractID, a.chargeId, p.body));
      return {
        result: { updated: true, id: a.chargeId, changes: p.changes },
        message: `Updated charge ${a.chargeId} "${p.charge!.name}" for ${p.charge!.company}: ${p.changes.map(c => `${c.field} ${c.from ?? '(empty)'} -> ${c.to}`).join(', ')}.`,
      };
    }],

    ['autotask_delete_contract_charge', async a => {
      const p = await planChange(a, true);
      if (p.problems.length > 0) throw new Error(`Nothing was deleted. ${p.problems.join(' ')}`);
      await sendOne(() => s.deleteContractCharge(p.contractID, a.chargeId));
      return { result: { deleted: true, id: a.chargeId }, message: `Deleted charge ${a.chargeId} "${p.charge!.name}" for ${p.charge!.company}.` };
    }],
  ];
}
