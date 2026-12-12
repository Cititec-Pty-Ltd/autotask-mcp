// autotask_check_time_entry: a read-only check of a time entry, prepared exactly
// as autotask_create_time_entry would prepare it. A gateway guard reads canCreate
// at the preview of a confirm write, so a problem the create would only hit after
// someone confirmed (a resource with several roles and none named, a bad start
// time) is refused before a code is issued. Problems with the input are a result
// (canCreate false); a failed API call is a tool error ("could not check").

import { TOOL_DEFINITIONS, TOOL_CATEGORIES } from '../src/handlers/tool.definitions';
import { AutotaskToolHandler } from '../src/handlers/tool.handler';
import { AutotaskService } from '../src/services/autotask.service';
import { Logger } from '../src/utils/logger';
import type { McpServerConfig } from '../src/types/mcp';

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

const NOW = new Date('2026-12-04T23:30:00Z');
const TWO_ROLES = [
  { roleID: 7, roleName: 'Administration' },
  { roleID: 8, roleName: 'Help Desk' },
];

function makeHandler(roles: Array<{ roleID: number; roleName: string }> = TWO_ROLES) {
  const service = new AutotaskService(config, logger);
  const createSpy = jest.spyOn(service, 'createTimeEntry').mockResolvedValue(4242);
  const ticketSpy = jest.spyOn(service, 'getTicket')
    .mockResolvedValue({ id: 442937, assignedResourceID: 99, assignedResourceRoleID: 3 } as any);
  const rolesSpy = jest.spyOn(service, 'searchResourceRoles').mockResolvedValue(roles as any);
  jest.spyOn(service, 'getResource').mockResolvedValue({ id: 12, defaultServiceDeskRoleID: null } as any);
  const handler = new AutotaskToolHandler(service, logger);
  jest.spyOn(handler, 'now').mockReturnValue(NOW);
  return { service, handler, createSpy, ticketSpy, rolesSpy };
}

function parse(r: { content: Array<{ text: string }>; isError?: boolean }) {
  return JSON.parse(r.content[0]!.text);
}

const BASE = { ticketID: 442937, resourceID: 12, dateWorked: '2026-12-05', hoursWorked: 0.5, summaryNotes: 'x' };

afterEach(() => {
  jest.restoreAllMocks();
});

describe('autotask_check_time_entry', () => {
  test('is a read-only tool with the same input schema as autotask_create_time_entry', () => {
    const check = TOOL_DEFINITIONS.find(t => t.name === 'autotask_check_time_entry')!;
    const create = TOOL_DEFINITIONS.find(t => t.name === 'autotask_create_time_entry')!;
    expect(check.annotations?.readOnlyHint).toBe(true);
    expect(check.inputSchema).toBe(create.inputSchema);
    expect(Object.values(TOOL_CATEGORIES).some(c => c.tools.includes('autotask_check_time_entry'))).toBe(true);
  });

  test('several roles, none named and no default: canCreate false naming the roles; nothing created', async () => {
    const { handler, createSpy } = makeHandler();
    const r = await handler.callTool('autotask_check_time_entry', { ...BASE });
    expect(r.isError).toBeFalsy();
    const body = parse(r);
    expect(body.data.canCreate).toBe(false);
    expect(body.data.problems).toEqual([expect.stringContaining('Administration (roleID 7), Help Desk (roleID 8)')]);
    expect(createSpy).not.toHaveBeenCalled();
  });

  test('the create refuses the same entry with the same message', async () => {
    const { handler, createSpy } = makeHandler();
    const check = parse(await handler.callTool('autotask_check_time_entry', { ...BASE }));
    const create = await handler.callTool('autotask_create_time_entry', { ...BASE });
    expect(create.isError).toBe(true);
    expect(create.content[0]!.text).toContain(check.data.problems[0]);
    expect(createSpy).not.toHaveBeenCalled();
  });

  test('a role named: canCreate true, with the role and the start and end the create would send', async () => {
    const { handler, createSpy } = makeHandler();
    const args = { ...BASE, roleName: 'help desk' };
    const body = parse(await handler.callTool('autotask_check_time_entry', args));
    expect(body.data).toEqual({
      canCreate: true, problems: [], resourceID: 12, roleID: 8, internalBillingCodeID: null,
      startDateTime: '2026-12-04T23:00:00Z', endDateTime: '2026-12-04T23:30:00Z',
    });
    expect(createSpy).not.toHaveBeenCalled();
    expect(args.roleName).toBe('help desk'); // the caller's arguments are not changed

    await handler.callTool('autotask_create_time_entry', args);
    expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({
      roleID: 8, startDateTime: body.data.startDateTime, endDateTime: body.data.endDateTime,
    }));
  });

  test('a start time without a zone is a problem', async () => {
    const { handler } = makeHandler([{ roleID: 7, roleName: 'Administration' }]);
    const body = parse(await handler.callTool('autotask_check_time_entry', {
      ...BASE, startDateTime: '2026-12-05T09:00:00',
    }));
    expect(body.data.canCreate).toBe(false);
    expect(body.data.problems).toEqual([expect.stringContaining('startDateTime must be an ISO 8601 date-time')]);
  });

  test('hoursWorked out of range is a problem', async () => {
    const { handler } = makeHandler([{ roleID: 7, roleName: 'Administration' }]);
    const body = parse(await handler.callTool('autotask_check_time_entry', { ...BASE, hoursWorked: 0 }));
    expect(body.data.canCreate).toBe(false);
    expect(body.data.problems).toEqual(['hoursWorked must be a number above 0 and at most 24.']);
  });

  test('no resource given is a problem (the create would only ask for one)', async () => {
    const { handler } = makeHandler();
    const { resourceID: _omit, ...noResource } = BASE;
    const body = parse(await handler.callTool('autotask_check_time_entry', noResource));
    expect(body.data.canCreate).toBe(false);
    expect(body.data.problems).toEqual([expect.stringContaining('Please specify who is logging this time')]);
  });

  test('a ticket that does not exist is a problem', async () => {
    const { handler, ticketSpy } = makeHandler();
    ticketSpy.mockResolvedValue(null as any);
    const body = parse(await handler.callTool('autotask_check_time_entry', { ...BASE }));
    expect(body.data.canCreate).toBe(false);
    expect(body.data.problems).toEqual(['No Ticket found matching "442937"']);
  });

  describe('start and end both given', () => {
    const ONE_ROLE = [{ roleID: 7, roleName: 'Administration' }];
    const BOTH = { ...BASE, startDateTime: '2026-12-05T09:00:00+11:00', endDateTime: '2026-12-05T10:00:00+11:00', hoursWorked: 1 };

    test('end before start is a problem, and the create refuses it too', async () => {
      const { handler, createSpy } = makeHandler(ONE_ROLE);
      const args = { ...BOTH, startDateTime: '2026-12-05T10:00:00+11:00', endDateTime: '2026-12-05T09:00:00+11:00' };
      const body = parse(await handler.callTool('autotask_check_time_entry', args));
      expect(body.data.canCreate).toBe(false);
      expect(body.data.problems).toEqual(['endDateTime must be after startDateTime.']);
      const create = await handler.callTool('autotask_create_time_entry', args);
      expect(create.isError).toBe(true);
      expect(createSpy).not.toHaveBeenCalled();
    });

    test('times without a zone are a problem', async () => {
      const { handler } = makeHandler(ONE_ROLE);
      const body = parse(await handler.callTool('autotask_check_time_entry', {
        ...BOTH, startDateTime: '2026-12-05T09:00:00', endDateTime: '2026-12-05T10:00:00',
      }));
      expect(body.data.canCreate).toBe(false);
      expect(body.data.problems).toEqual([expect.stringContaining('startDateTime must be an ISO 8601 date-time')]);
    });

    test('hoursWorked out of range is a problem', async () => {
      const { handler } = makeHandler(ONE_ROLE);
      const body = parse(await handler.callTool('autotask_check_time_entry', { ...BOTH, hoursWorked: 0 }));
      expect(body.data.canCreate).toBe(false);
      expect(body.data.problems).toEqual(['hoursWorked must be a number above 0 and at most 24.']);
    });

    test('hoursWorked more than the time between start and end is a problem', async () => {
      const { handler, createSpy } = makeHandler(ONE_ROLE);
      const body = parse(await handler.callTool('autotask_check_time_entry', { ...BOTH, hoursWorked: 3 }));
      expect(body.data.canCreate).toBe(false);
      expect(body.data.problems).toEqual(['hoursWorked (3) is more than the 1 h between startDateTime and endDateTime.']);
      const create = await handler.callTool('autotask_create_time_entry', { ...BOTH, hoursWorked: 3 });
      expect(create.isError).toBe(true);
      expect(createSpy).not.toHaveBeenCalled();
    });

    test('a valid entry passes and the times are sent exactly as given', async () => {
      const { handler, createSpy } = makeHandler(ONE_ROLE);
      const args = { ...BOTH, hoursWorked: 0.75 }; // less than the span (a break) is fine
      const body = parse(await handler.callTool('autotask_check_time_entry', args));
      expect(body.data).toEqual({
        canCreate: true, problems: [], resourceID: 12, roleID: 7, internalBillingCodeID: null,
        startDateTime: BOTH.startDateTime, endDateTime: BOTH.endDateTime,
      });
      const create = await handler.callTool('autotask_create_time_entry', args);
      expect(create.isError).toBeFalsy();
      expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({
        roleID: 7, hoursWorked: 0.75, startDateTime: BOTH.startDateTime, endDateTime: BOTH.endDateTime,
      }));
    });
  });

  test('a failed default-role lookup is a tool error, not canCreate false', async () => {
    const { service, handler } = makeHandler();
    jest.spyOn(service, 'getResource').mockRejectedValue(new Error('Autotask API 503'));
    const r = await handler.callTool('autotask_check_time_entry', { ...BASE });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain("Could not read resource 12's default Service Desk role");
    expect(r.content[0]!.text).not.toContain('has no default Service Desk role');
  });

  test('a default role found among several is used without a problem', async () => {
    const { service, handler } = makeHandler();
    jest.spyOn(service, 'getResource').mockResolvedValue({ id: 12, defaultServiceDeskRoleID: 8 } as any);
    const body = parse(await handler.callTool('autotask_check_time_entry', { ...BASE }));
    expect(body.data.canCreate).toBe(true);
    expect(body.data.roleID).toBe(8);
  });

  test('a failed API call is a tool error, not canCreate false (a guard lets the write through)', async () => {
    const { handler, rolesSpy } = makeHandler();
    rolesSpy.mockRejectedValue(new Error('Autotask API 503'));
    const r = await handler.callTool('autotask_check_time_entry', { ...BASE });
    expect(r.isError).toBe(true);
  });
});
