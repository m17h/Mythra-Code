// Which limit holds a queued sub-agent back (delegation/slots.ts), so the window can say why it waits.
// Null when it isn't queued, or waits for something else.
export const V22_SLOT_WAITS = `
ALTER TABLE delegated_tasks ADD COLUMN waits_for_slot TEXT
  CHECK (waits_for_slot IS NULL OR waits_for_slot IN ('thread', 'machine'));
`;
