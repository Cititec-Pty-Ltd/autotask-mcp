import { ticketCardFromResult } from '../src/utils/ticket-card-result';

const card = { id: 7, ticketNumber: 'T20260101.0001', title: 'Test' };
const text = (value: string) => [{ type: 'text', text: value }];

describe('ticketCardFromResult', () => {
  it('reads the card from structuredContent when the text is prose', () => {
    const result = { content: text('Ticket T20260101.0001: Test'), structuredContent: { message: 'ok', data: { _card: card } } };
    expect(ticketCardFromResult(result)).toEqual(card);
  });

  it('still reads JSON text that carries the card', () => {
    expect(ticketCardFromResult({ content: text(JSON.stringify({ data: { _card: card } })) })).toEqual(card);
  });

  it.each([
    ['an error', { isError: true, content: text('{"error":"not found"}') }],
    ['a record without a card', { content: text('prose'), structuredContent: { data: { id: 7 } } }],
    ['a card without a ticket number', { structuredContent: { data: { _card: { id: 7 } } } }],
    ['no content', {}],
    ['nothing', undefined],
  ])('returns null for %s', (_name, result) => {
    expect(ticketCardFromResult(result)).toBeNull();
  });
});
