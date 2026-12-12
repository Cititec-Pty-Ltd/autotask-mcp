// Gaps found by a live test on the Cititec tenant (moving a ticket that has a
// time entry to another company):
// - autotask_create_time_entry on a Service ticket was refused by Autotask
//   ("TimeEntries for Service tickets require a start and stop time"): the
//   handler now fills start and end the way autotask_complete_ticket does.
// - autotask_create_ticket on a tenant with no default priority was refused
//   after the write was confirmed: AUTOTASK_DEFAULT_PRIORITY gives one.
// - autotask_update_ticket could not set the resolution, so a ticket could
//   not be closed with a resolution without logging time.

import { TOOL_DEFINITIONS } from '../src/handlers/tool.definitions';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { AutotaskService } from '../src/services/autotask.service';
import { Logger } from '../src/utils/logger';
import type { McpServerConfig } from '../src/types/mcp';
import { loadEnvironmentConfig, parseDefaultPriority } from '../src/utils/config';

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

// 2026-12-04 23:30 UTC is already 5 Dec in Sydney (+11:00).
const NOW = new Date('2026-12-04T23:30:00Z');

afterEach(() => {
  jest.restoreAllMocks();
});

function timeEntryHandler() {
  const service = new AutotaskService(config, logger);
  const createSpy = jest.spyOn(service, 'createTimeEntry').mockResolvedValue(115362);
  const handler = new AutotaskToolHandler(service, logger);
  jest.spyOn(handler, 'now').mockReturnValue(NOW);
  return { handler, createSpy };
}

describe('autotask_create_time_entry fills start and end on ticket entries', () => {
  test('neither given and dateWorked is the local today: ends now, starts hoursWorked earlier', async () => {
    const { handler, createSpy } = timeEntryHandler();
    const result = await handler.callTool('autotask_create_time_entry', {
      ticketID: 442937, resourceID: 12, roleID: 7, dateWorked: '2026-12-05', hoursWorked: 0.1, summaryNotes: 'x',
    });
    expect(result.isError).toBeFalsy();
    expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({
      startDateTime: '2026-12-04T23:24:00Z',
      endDateTime: '2026-12-04T23:30:00Z',
    }));
  });

  test('start given: end is worked out from hoursWorked', async () => {
    const { handler, createSpy } = timeEntryHandler();
    const result = await handler.callTool('autotask_create_time_entry', {
      ticketID: 442937, resourceID: 12, roleID: 7, dateWorked: '2026-12-01', hoursWorked: 0.5,
      startDateTime: '2026-12-01T10:00:00+11:00', summaryNotes: 'x',
    });
    expect(result.isError).toBeFalsy();
    expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({
      startDateTime: '2026-11-30T23:00:00Z',
      endDateTime: '2026-11-30T23:30:00Z',
    }));
  });

  test('another day with neither given is sent as before (no times invented)', async () => {
    const { handler, createSpy } = timeEntryHandler();
    const result = await handler.callTool('autotask_create_time_entry', {
      ticketID: 442937, resourceID: 12, roleID: 7, dateWorked: '2026-11-20', hoursWorked: 1, summaryNotes: 'x',
    });
    expect(result.isError).toBeFalsy();
    const sent = createSpy.mock.calls[0][0] as Record<string, unknown>;
    expect(sent.startDateTime).toBeUndefined();
    expect(sent.endDateTime).toBeUndefined();
  });

  test('a time with no zone is refused before anything is sent', async () => {
    const { handler, createSpy } = timeEntryHandler();
    const result = await handler.callTool('autotask_create_time_entry', {
      ticketID: 442937, resourceID: 12, roleID: 7, dateWorked: '2026-12-05', hoursWorked: 1,
      startDateTime: '2026-12-05T10:00:00', summaryNotes: 'x',
    });
    expect(result.isError).toBe(true);
    expect(createSpy).not.toHaveBeenCalled();
  });

  test('both given are sent exactly as given', async () => {
    const { handler, createSpy } = timeEntryHandler();
    const result = await handler.callTool('autotask_create_time_entry', {
      ticketID: 442937, resourceID: 12, roleID: 7, dateWorked: '2026-12-05', hoursWorked: 1,
      startDateTime: '2026-12-05T09:00:00+11:00', endDateTime: '2026-12-05T10:00:00+11:00', summaryNotes: 'x',
    });
    expect(result.isError).toBeFalsy();
    expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({
      startDateTime: '2026-12-05T09:00:00+11:00',
      endDateTime: '2026-12-05T10:00:00+11:00',
    }));
  });

  test('both given without a zone, or with the end before the start, are refused before anything is sent', async () => {
    const { handler, createSpy } = timeEntryHandler();
    const base = { ticketID: 442937, resourceID: 12, roleID: 7, dateWorked: '2026-12-05', hoursWorked: 1, summaryNotes: 'x' };
    const noZone = await handler.callTool('autotask_create_time_entry', {
      ...base, startDateTime: '2026-12-05T09:00:00', endDateTime: '2026-12-05T10:00:00',
    });
    expect(noZone.isError).toBe(true);
    const backwards = await handler.callTool('autotask_create_time_entry', {
      ...base, startDateTime: '2026-12-05T10:00:00Z', endDateTime: '2026-12-05T09:00:00Z',
    });
    expect(backwards.isError).toBe(true);
    expect(createSpy).not.toHaveBeenCalled();
  });

  test('task entries are not touched', async () => {
    const { handler, createSpy } = timeEntryHandler();
    const result = await handler.callTool('autotask_create_time_entry', {
      taskID: 777, resourceID: 12, roleID: 9, dateWorked: '2026-12-05', hoursWorked: 1, summaryNotes: 'x',
    });
    expect(result.isError).toBeFalsy();
    expect((createSpy.mock.calls[0][0] as Record<string, unknown>).startDateTime).toBeUndefined();
  });
});

describe('AUTOTASK_DEFAULT_PRIORITY', () => {
  test('parse: unset means none, digits only, anything else throws', () => {
    expect(parseDefaultPriority(undefined)).toBeUndefined();
    expect(parseDefaultPriority(' ')).toBeUndefined();
    expect(parseDefaultPriority(' 3 ')).toBe(3);
    for (const bad of ['Low', '0', '-1', '1.5']) {
      expect(() => parseDefaultPriority(bad)).toThrow(/Invalid AUTOTASK_DEFAULT_PRIORITY/);
    }
  });

  test('loadEnvironmentConfig reads it in env mode', () => {
    const saved = process.env.AUTOTASK_DEFAULT_PRIORITY;
    try {
      process.env.AUTOTASK_DEFAULT_PRIORITY = '3';
      expect(loadEnvironmentConfig().autotask.defaultPriority).toBe(3);
    } finally {
      if (saved === undefined) delete process.env.AUTOTASK_DEFAULT_PRIORITY;
      else process.env.AUTOTASK_DEFAULT_PRIORITY = saved;
    }
  });

  function ticketHandler(defaultPriority?: number) {
    const service = new AutotaskService(config, logger);
    const createSpy = jest.spyOn(service, 'createTicket').mockResolvedValue(601);
    const handler = new AutotaskToolHandler(service, logger, false, { defaultPriority });
    // Read-back after create is best-effort; keep it out of the way.
    jest.spyOn(handler as any, 'describeCreatedTicket').mockResolvedValue({ id: 601, ticketNumber: 'T1' });
    return { handler, createSpy };
  }
  const ticket = { companyID: 0, title: 't', description: 'd', status: 1, dueDateTime: '2099-12-01T05:00:00Z' };

  test('used when the caller gives no priority', async () => {
    const { handler, createSpy } = ticketHandler(3);
    const result = await handler.callTool('autotask_create_ticket', { ...ticket });
    expect(result.isError).toBeFalsy();
    expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({ priority: 3 }));
    expect(result.content[0].text).toContain('Default priority used (priority 3)');
  });

  test('an explicit priority always wins', async () => {
    const { handler, createSpy } = ticketHandler(3);
    const result = await handler.callTool('autotask_create_ticket', { ...ticket, priority: 1 });
    expect(result.isError).toBeFalsy();
    expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({ priority: 1 }));
  });
});

describe('autotask_update_ticket resolution', () => {
  test('is in the tool schema', () => {
    const def = TOOL_DEFINITIONS.find(t => t.name === 'autotask_update_ticket')!;
    expect((def.inputSchema as any).properties.resolution.type).toBe('string');
  });

  test('is sent with the status, without logging time', async () => {
    const service = new AutotaskService(config, logger);
    const updateSpy = jest.spyOn(service, 'updateTicket').mockResolvedValue(undefined as any);
    const timeSpy = jest.spyOn(service, 'createTimeEntry');
    const handler = new AutotaskToolHandler(service, logger);
    const result = await handler.callTool('autotask_update_ticket', {
      ticketId: 442937, status: 5, resolution: 'Test complete.',
    });
    expect(result.isError).toBeFalsy();
    expect(updateSpy).toHaveBeenCalledWith(442937, expect.objectContaining({ status: 5, resolution: 'Test complete.' }));
    expect(timeSpy).not.toHaveBeenCalled();
  });
});
