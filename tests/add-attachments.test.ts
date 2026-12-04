// autotask_add_attachments: uploads 1 to 10 files to a ticket, a ticket note or a time entry,
// one POST per file to /{Tickets|TicketNotes|TimeEntries}/{id}/Attachments. Every argument is
// checked before anything is sent, the parent is read first, a failed file does not stop the
// rest, and the base64 content never appears in the result or the logs.

import { AutotaskToolHandler, redactArgsForLog } from '../src/handlers/tool.handler';
import {
  TOOL_DEFINITIONS,
  TOOL_CATEGORIES,
  ADD_ATTACHMENTS_MAX_FILES,
  ADD_ATTACHMENTS_MAX_TOTAL_BYTES,
} from '../src/handlers/tool.definitions';
import { AutotaskService, MAX_ATTACHMENT_BYTES } from '../src/services/autotask.service';
import { Logger } from '../src/utils/logger';
import type { McpServerConfig } from '../src/types/mcp';
import { _resetZoneUrlCache } from '../src/utils/config';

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

function respond(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status >= 400 ? 'Error' : 'OK',
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

interface Call { method: string; path: string; body?: any }

const PARENTS: Record<string, { entity: string; id: number; record: Record<string, unknown> }> = {
  ticket: { entity: 'Tickets', id: 1001, record: { id: 1001, ticketNumber: 'T20261204.0001' } },
  ticket_note: { entity: 'TicketNotes', id: 2002, record: { id: 2002, ticketID: 1001 } },
  time_entry: { entity: 'TimeEntries', id: 3003, record: { id: 3003, ticketID: 1001 } },
};

/**
 * A fake Autotask. GET of a known parent returns it, anything else 404. Each attachment POST
 * gets the next item ID, unless its title is in `failTitles`: that HTTP status, or 0 for a
 * network error.
 */
function fakeAutotask(failTitles: Record<string, number> = {}): Call[] {
  const calls: Call[] = [];
  let nextId = 500;
  jest.spyOn(global, 'fetch' as any).mockImplementation(async (url: any, init: any) => {
    const u = new URL(String(url));
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(init.body) : undefined;
    const path = u.pathname.replace('/ATServicesRest/v1.0', '');
    calls.push({ method, path, body });
    const get = path.match(/^\/(Tickets|TicketNotes|TimeEntries)\/(\d+)$/);
    if (method === 'GET' && get) {
      const p = Object.values(PARENTS).find(x => x.entity === get[1] && x.id === Number(get[2]));
      return p ? respond(200, { item: p.record }) : respond(404, { errors: ['Not found'] });
    }
    if (method === 'POST' && /^\/(Tickets|TicketNotes|TimeEntries)\/\d+\/Attachments$/.test(path)) {
      const fail = failTitles[body.title];
      if (fail === 0) throw new TypeError('fetch failed');
      if (fail !== undefined) return respond(fail, { errors: ['File type not allowed'] });
      return respond(200, { itemId: nextId++ });
    }
    // Name look-ups by the response formatter.
    if (method === 'POST' && path.endsWith('/query')) return respond(200, { items: [], pageDetails: {} });
    throw new Error(`Unrouted ${method} ${path}`);
  });
  return calls;
}

function handler(logger = new Logger('error')): AutotaskToolHandler {
  return new AutotaskToolHandler(new AutotaskService(config, logger), logger);
}

function parse(result: { content: Array<{ text: string }> }): any {
  return JSON.parse(result.content[0].text);
}

const b64 = (text: string) => Buffer.from(text).toString('base64');
const FILE_A = { title: 'log.txt', data: b64('first file'), contentType: 'text/plain' };
const FILE_B = { title: 'screenshot.png', data: b64('second file bytes'), fullPath: 'screenshot.png' };

// Name look-ups (POST .../query) the response formatter makes are reads, not uploads.
const api = (calls: Call[]) => calls.filter(c => !c.path.endsWith('/query'));
const posts = (calls: Call[]) => api(calls).filter(c => c.method === 'POST');

beforeEach(() => _resetZoneUrlCache());
afterEach(() => jest.restoreAllMocks());

describe('autotask_add_attachments definition', () => {
  const def = TOOL_DEFINITIONS.find(t => t.name === 'autotask_add_attachments')!;

  test('is a non-destructive, non-idempotent write in the tickets category', () => {
    expect(def.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    expect(def.inputSchema.required).toEqual(['parentType', 'parentId', 'files']);
    expect((def.inputSchema.properties as any).parentType.enum).toEqual(['ticket', 'ticket_note', 'time_entry']);
    expect((def.inputSchema.properties as any).files.maxItems).toBe(ADD_ATTACHMENTS_MAX_FILES);
    expect(TOOL_CATEGORIES.tickets.tools).toContain('autotask_add_attachments');
    expect(TOOL_CATEGORIES.tickets.tools).toContain('autotask_create_ticket_attachment');
  });

  test('the description says it is a write, the limits, and that each file is its own attachment', () => {
    expect(def.description).toMatch(/^Write/);
    expect(def.description).toContain('10 files');
    expect(def.description).toContain('3 MB per file');
    expect(def.description).toContain('base64');
    expect(def.description).toContain('each file becomes its own attachment');
  });
});

describe('autotask_add_attachments: each parent type', () => {
  test.each([
    ['ticket', '/Tickets/1001', 'ticket T20261204.0001 (ID 1001)'],
    ['ticket_note', '/TicketNotes/2002', 'ticket note 2002 on ticket 1001'],
    ['time_entry', '/TimeEntries/3003', 'time entry 3003 on ticket 1001'],
  ])('%s: reads the parent once, then one POST per file in order', async (parentType, base, label) => {
    const calls = fakeAutotask();
    const parentId = PARENTS[parentType].id;
    const result = await handler().callTool('autotask_add_attachments', { parentType, parentId, files: [FILE_A, FILE_B] });

    expect(result.isError).toBeFalsy();
    expect(api(calls).map(c => `${c.method} ${c.path}`)).toEqual([
      `GET ${base}`, `POST ${base}/Attachments`, `POST ${base}/Attachments`,
    ]);
    const [a, b] = posts(calls).map(c => c.body);
    expect(a).toMatchObject({
      title: 'log.txt', fullPath: 'log.txt', data: FILE_A.data, contentType: 'text/plain',
      attachmentType: 'FILE_ATTACHMENT', publish: 1, parentId,
    });
    expect(b).toMatchObject({ title: 'screenshot.png', fullPath: 'screenshot.png', data: FILE_B.data, publish: 1 });
    expect(b.contentType).toBeUndefined();
    // parentType 4 is sent on ticket attachments only, as before.
    expect(a.parentType).toBe(parentType === 'ticket' ? 4 : undefined);

    const out = parse(result);
    expect(out.message).toBe(`Added 2 attachments to ${label}.`);
    expect(out.data).toMatchObject({
      parent: { type: parentType, id: parentId, label },
      publish: 1, requested: 2, added: 2, failed: 0, totalBytes: 10 + 17,
      files: [
        { title: 'log.txt', sizeBytes: 10, outcome: 'added', attachmentId: 500 },
        { title: 'screenshot.png', sizeBytes: 17, outcome: 'added', attachmentId: 501 },
      ],
    });
  });
});

describe('autotask_add_attachments: failures', () => {
  test('one file failing does not stop the others; each POST is sent once', async () => {
    const calls = fakeAutotask({ 'bad.exe': 400 });
    const files = [FILE_A, { title: 'bad.exe', data: b64('MZ') }, FILE_B];
    const result = await handler().callTool('autotask_add_attachments', { parentType: 'ticket', parentId: 1001, files });

    expect(result.isError).toBeFalsy();
    expect(posts(calls).map(c => c.body.title)).toEqual(['log.txt', 'bad.exe', 'screenshot.png']);
    const out = parse(result);
    expect(out.data).toMatchObject({ requested: 3, added: 2, failed: 1 });
    expect(out.data.files[0]).toMatchObject({ outcome: 'added', attachmentId: 500 });
    expect(out.data.files[1]).toMatchObject({ title: 'bad.exe', sizeBytes: 2, outcome: 'failed' });
    expect(out.data.files[1].attachmentId).toBeUndefined();
    expect(out.data.files[1].error).toContain('File type not allowed');
    expect(out.data.files[2]).toMatchObject({ outcome: 'added', attachmentId: 501 });
    expect(out.message).toContain('Added 2 of 3 attachments');
    expect(out.message).toContain('1 failed');
    expect(out.data.files[1].maybeSaved).toBeUndefined();
    expect(out.message).toContain('Autotask refused the failed files, so they were not saved.');
  });

  test.each([
    ['ticket', 'HTTP 500', 500, "check the ticket's attachments with autotask_search_ticket_attachments"],
    ['ticket_note', 'a network error', 0, "check the ticket note's attachments with autotask_search_ticket_note_attachments"],
    ['time_entry', 'HTTP 503', 503, "check the time entry's attachments in Autotask"],
  ])('%s, %s: the file may have been saved, so the result says to check before resending', async (parentType, _what, status, check) => {
    fakeAutotask({ 'maybe.pdf': status });
    const files = [FILE_A, { title: 'maybe.pdf', data: b64('%PDF') }];
    const result = await handler().callTool('autotask_add_attachments', { parentType, parentId: PARENTS[parentType].id, files });
    const out = parse(result);
    expect(out.data).toMatchObject({ added: 1, failed: 1 });
    expect(out.data.files[1]).toMatchObject({ title: 'maybe.pdf', outcome: 'failed', maybeSaved: true });
    expect(out.message).toContain('1 of the failed files (maybeSaved: true) may have been saved anyway');
    expect(out.message).toContain(check);
    expect(out.message).not.toContain('not saved');
  });

  test('a missing parent is refused after one read, nothing uploaded', async () => {
    const calls = fakeAutotask();
    for (const parentType of ['ticket', 'ticket_note', 'time_entry']) {
      const result = await handler().callTool('autotask_add_attachments', { parentType, parentId: 9999, files: [FILE_A] });
      expect(result.isError).toBe(true);
      expect(parse(result).error).toMatch(/^No (ticket|ticket note|time entry) found with ID 9999\. Nothing was uploaded\./);
    }
    expect(calls.map(c => c.method)).toEqual(['GET', 'GET', 'GET']);
  });

  const refused: Array<[string, Record<string, unknown>, RegExp]> = [
    ['bad base64', { files: [FILE_A, { title: 'x.bin', data: 'not*valid*base64!!!' }] }, /files\[1\] \("x\.bin"\): `data` is not valid base64/],
    ['an empty file', { files: [{ title: 'empty.txt', data: '' }] }, /data \(base64-encoded file content\) is required/],
    ['an oversize file', { files: [{ title: 'big.bin', data: Buffer.alloc(MAX_ATTACHMENT_BYTES + 1).toString('base64') }] }, /exceeds the Autotask 3MB/],
    ['too many files', { files: Array.from({ length: ADD_ATTACHMENTS_MAX_FILES + 1 }, (_, i) => ({ title: `f${i}.txt`, data: b64('x') })) }, /Too many files: 11\. At most 10/],
    ['no files', { files: [] }, /files must be a list of 1 to 10/],
    ['a blank title', { files: [{ title: '   ', data: b64('x') }] }, /files\[0\]\.title is required/],
    ['a title with a folder', { files: [{ title: 'C:\\Temp\\setup.msi', data: b64('x') }] }, /without folders/],
    ['a title with a line break', { files: [{ title: 'a\nb.txt', data: b64('x') }] }, /control characters/],
    ['a bad content type', { files: [{ title: 'a.txt', data: b64('x'), contentType: 'not a mime type' }] }, /contentType must be a MIME type/],
    ['a bad parent type', { parentType: 'project' }, /parentType must be one of ticket, ticket_note, time_entry/],
    ['a bad parent ID', { parentId: -4 }, /parentId must be a positive integer ID/],
    ['publish 3', { publish: 3 }, /publish must be 1 \(All Autotask Users\) or 2 \(Internal Users Only\)/],
  ];
  test.each(refused)('%s: the whole call is refused before any request', async (_name, override, error) => {
    const calls = fakeAutotask();
    const args = { parentType: 'ticket', parentId: 1001, files: [FILE_A], ...override };
    const result = await handler().callTool('autotask_add_attachments', args);
    expect(result.isError).toBe(true);
    expect(parse(result).error).toMatch(error);
    expect(calls).toEqual([]);
  });

  test('files over the per-call total are refused before any request', async () => {
    const calls = fakeAutotask();
    // 4 files of 3 MB = 12,582,912 bytes, each within the per-file limit.
    const big = Buffer.alloc(MAX_ATTACHMENT_BYTES).toString('base64');
    const files = Array.from({ length: 4 }, (_, i) => ({ title: `part${i}.bin`, data: big }));
    const result = await handler().callTool('autotask_add_attachments', { parentType: 'ticket', parentId: 1001, files });
    expect(result.isError).toBe(true);
    expect(parse(result).error).toContain(`over the ${ADD_ATTACHMENTS_MAX_TOTAL_BYTES}-byte limit per call`);
    expect(calls).toEqual([]);
  });
});

describe('autotask_add_attachments: publish', () => {
  test.each([[undefined, 1], [1, 1], [2, 2]])('publish %p is sent as %p on every file', async (publish, sent) => {
    const calls = fakeAutotask();
    const args: Record<string, unknown> = { parentType: 'ticket_note', parentId: 2002, files: [FILE_A, FILE_B] };
    if (publish !== undefined) args.publish = publish;
    const result = await handler().callTool('autotask_add_attachments', args);
    expect(posts(calls).map(c => c.body.publish)).toEqual([sent, sent]);
    expect(parse(result).data.publish).toBe(sent);
  });
});

describe('autotask_add_attachments: the file content is never echoed', () => {
  test('not in the result, not in a refusal, not in the logs', async () => {
    const debug = new Logger('debug');
    const lines: string[] = [];
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      jest.spyOn(debug, level).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      });
    }
    fakeAutotask({ 'bad.exe': 400 });
    const secret = b64('confidential file content that must not be echoed anywhere at all');
    const files = [{ title: 'a.txt', data: secret }, { title: 'bad.exe', data: secret }];

    const ok = await handler(debug).callTool('autotask_add_attachments', { parentType: 'ticket', parentId: 1001, files });
    const refused = await handler(debug).callTool('autotask_add_attachments', {
      parentType: 'ticket', parentId: 1001, files: [{ title: 'a.txt', data: secret }, { title: 'b.txt', data: secret + '!!' }],
    });

    expect(ok.content[0].text).not.toContain(secret);
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).not.toContain(secret);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('\n')).not.toContain(secret);
    expect(lines.join('\n')).toContain('characters omitted');
  });

  test('redactArgsForLog replaces string data at any depth and keeps the rest', () => {
    expect(redactArgsForLog({ ticketId: 1, data: 'QUJD', files: [{ title: 't', data: 'REVG' }], other: { data: 5 } }))
      .toEqual({ ticketId: 1, data: '[4 characters omitted]', files: [{ title: 't', data: '[4 characters omitted]' }], other: { data: 5 } });
  });
});

describe('autotask_create_ticket_attachment still works', () => {
  test('posts one file to /Tickets/{id}/Attachments as before', async () => {
    const calls = fakeAutotask();
    const result = await handler().callTool('autotask_create_ticket_attachment', { ticketId: 1001, title: 'log.txt', data: FILE_A.data });
    expect(result.isError).toBeFalsy();
    expect(api(calls).map(c => `${c.method} ${c.path}`)).toEqual(['POST /Tickets/1001/Attachments']);
    expect(calls[0].body).toEqual({
      title: 'log.txt', fullPath: 'log.txt', data: FILE_A.data, attachmentType: 'FILE_ATTACHMENT',
      publish: 1, parentId: 1001, parentType: 4,
    });
    expect(parse(result).data).toBe(500);
  });
});
