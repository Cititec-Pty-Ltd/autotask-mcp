// Lazy-loaded picklist cache for Autotask field values (queues, statuses, priorities, etc.)

import { createHash } from 'node:crypto';
import { Logger } from '../utils/logger.js';

export interface PicklistValue {
  value: string;
  label: string;
  isDefaultValue?: boolean;
  sortOrder?: number;
  isActive?: boolean;
  isSystem?: boolean;
  parentValue?: string;
}

export interface FieldInfo {
  name: string;
  dataType: string;
  length?: number;
  isRequired: boolean;
  isReadOnly: boolean;
  isQueryable: boolean;
  isReference: boolean;
  referenceEntityType?: string;
  isPickList: boolean;
  picklistValues?: PicklistValue[];
  picklistParentValueField?: string;
}

type FieldInfoFn = (entityType: string, opts?: { signal?: AbortSignal }) => Promise<FieldInfo[]>;

/**
 * How long entity field info (picklists: queues, statuses, priorities, ...)
 * is reused. A new or renamed picklist value can take up to this long to show.
 */
export const FIELD_INFO_TTL_MS = 60 * 60_000;

type FieldInfoEntry = { expires: number; value: Promise<FieldInfo[]> };

/**
 * Process-wide field info store, keyed by a SHA-256 hash of the tenant key
 * (the lowercased API username, the same identity MappingService keys its
 * shared store by) plus the entity name.
 *
 * In gateway mode a new ToolHandler, and so a new PicklistCache, is built per
 * request, so a per-instance Map cached nothing in practice: every ticket
 * card, ticket write and list_queues/statuses/priorities call paid an extra
 * entityInformation request. Two tenants can never share an entry because the
 * key IS the tenant identity (see the cross-tenant incident of 2026-06-03 in
 * mapping.service.ts). An in-flight load is shared; a failed or empty load is
 * dropped at once so the next call retries.
 */
const fieldInfoStore = new Map<string, FieldInfoEntry>();

/**
 * Reset the process-wide field info store. Intended for tests only.
 */
export function _resetFieldInfoStore(): void {
  fieldInfoStore.clear();
}

function tenantPrefix(tenantKey: string): string {
  return createHash('sha256').update(tenantKey.toLowerCase()).digest('hex');
}

export class PicklistCache {
  // The shared store when a tenant key is known; otherwise (tests, or
  // credentials not yet known) an instance-local one, so nothing unkeyed is
  // ever shared between requests.
  private store: Map<string, FieldInfoEntry>;
  private prefix: string;
  private ttlMs: number;
  private logger: Logger;
  private getFieldInfoFn: FieldInfoFn;

  constructor(
    logger: Logger,
    getFieldInfoFn: FieldInfoFn,
    options: { tenantKey?: string | null | undefined; ttlMs?: number | undefined } = {}
  ) {
    this.logger = logger;
    this.getFieldInfoFn = getFieldInfoFn;
    this.ttlMs = options.ttlMs ?? FIELD_INFO_TTL_MS;
    if (options.tenantKey) {
      this.store = fieldInfoStore;
      this.prefix = tenantPrefix(options.tenantKey);
    } else {
      this.store = new Map();
      this.prefix = 'local';
    }
  }

  private key(entityType: string): string {
    return `${this.prefix}|${entityType}`;
  }

  /**
   * Store `value` for this tenant and entity. The TTL restarts when it
   * resolves. A rejected or empty result is dropped (only while it is still
   * the stored entry) so the next call retries.
   */
  private remember(entityType: string, value: Promise<FieldInfo[]>): void {
    const key = this.key(entityType);
    const entry: FieldInfoEntry = { expires: Date.now() + this.ttlMs, value };
    this.store.set(key, entry);
    const drop = () => {
      if (this.store.get(key) === entry) this.store.delete(key);
    };
    value.then(
      (fields) => {
        if (!fields || fields.length === 0) drop();
        else entry.expires = Date.now() + this.ttlMs;
      },
      drop
    );
  }

  /**
   * Get field info for an entity type (lazy-loaded, cached for the TTL)
   */
  async getFields(entityType: string, opts?: { signal?: AbortSignal }): Promise<FieldInfo[]> {
    // Cached or already loading: share it.
    const hit = this.store.get(this.key(entityType));
    if (hit && hit.expires > Date.now()) {
      return hit.value;
    }

    // Cancellable load: kept out of the store while in flight so an abort
    // cannot reject a promise other callers are sharing; cached on success.
    if (opts?.signal) {
      const fields = await this.loadFields(entityType, opts.signal);
      const current = this.store.get(this.key(entityType));
      if (!current || current.expires <= Date.now()) {
        this.remember(entityType, Promise.resolve(fields));
      }
      return fields;
    }

    const loadPromise = this.loadFields(entityType);
    this.remember(entityType, loadPromise);
    return loadPromise;
  }

  /**
   * Get picklist values for a specific field on an entity type
   */
  async getPicklistValues(entityType: string, fieldName: string): Promise<PicklistValue[]> {
    const fields = await this.getFields(entityType);
    const field = fields.find(f => f.name.toLowerCase() === fieldName.toLowerCase());

    if (!field || !field.isPickList || !field.picklistValues) {
      return [];
    }

    return field.picklistValues.filter(v => v.isActive !== false);
  }

  /**
   * Get queues (picklist values for the queueID field on Tickets)
   */
  async getQueues(): Promise<PicklistValue[]> {
    return this.getPicklistValues('Tickets', 'queueID');
  }

  /**
   * Get ticket statuses
   */
  async getTicketStatuses(): Promise<PicklistValue[]> {
    return this.getPicklistValues('Tickets', 'status');
  }

  /**
   * Get ticket priorities
   */
  async getTicketPriorities(): Promise<PicklistValue[]> {
    return this.getPicklistValues('Tickets', 'priority');
  }

  /**
   * Clear this tenant's cached field info (e.g. if picklist values change).
   * Never touches another tenant's entries.
   */
  clearCache(entityType?: string): void {
    if (entityType) {
      this.store.delete(this.key(entityType));
      return;
    }
    const prefix = `${this.prefix}|`;
    for (const key of [...this.store.keys()]) {
      if (key.startsWith(prefix)) this.store.delete(key);
    }
  }

  private async loadFields(entityType: string, signal?: AbortSignal): Promise<FieldInfo[]> {
    this.logger.debug(`Loading field info for entity: ${entityType}`);
    try {
      const fields = signal
        ? await this.getFieldInfoFn(entityType, { signal })
        : await this.getFieldInfoFn(entityType);
      this.logger.debug(`Loaded ${fields.length} fields for ${entityType}`);
      return fields;
    } catch (error) {
      // Rethrow every failure (abort or vendor) so getFields never caches an
      // empty result; the next call retries. Callers decide how to degrade.
      if (!(error instanceof Error && error.name === 'AbortError')) {
        this.logger.error(`Failed to load field info for ${entityType}:`, error);
      }
      throw error;
    }
  }
}
