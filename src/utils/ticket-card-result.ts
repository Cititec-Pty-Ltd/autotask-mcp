/**
 * Finds the ticket card in an autotask_get_ticket_details result, for the
 * ticket card UI (ui/ticket-card.ts). Kept here so it can be unit tested.
 *
 * The card is in structuredContent ({ message, data: { _card } }). The text
 * content is prose for the model and leaves `_card` out. JSON text that does
 * carry `_card` is still accepted, for servers that send only text.
 */
export interface CardIdentity {
  id: number;
  ticketNumber: string;
}

function cardIn(payload: unknown): CardIdentity | null {
  const card = (payload as { data?: { _card?: CardIdentity } } | null | undefined)?.data?._card;
  return card && typeof card.id === 'number' && card.ticketNumber ? card : null;
}

export function ticketCardFromResult<T extends CardIdentity>(result: unknown): T | null {
  const r = result as {
    structuredContent?: unknown;
    content?: Array<{ type?: string; text?: string }>;
  } | null | undefined;
  const structured = cardIn(r?.structuredContent);
  if (structured) return structured as T;
  for (const part of Array.isArray(r?.content) ? r.content : []) {
    if (part?.type !== 'text' || !part.text) continue;
    try {
      const card = cardIn(JSON.parse(part.text));
      if (card) return card as T;
    } catch {
      /* prose, not JSON */
    }
  }
  return null;
}
