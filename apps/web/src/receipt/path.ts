/**
 * Where an attempt's Receipt lives in the URL. `from: "inbox"` means it was opened from the Inbox,
 * so acting on it (Keep, Discard, Mark reviewed) goes back there and the Inbox advances.
 */
export function receiptPath(projectId: string, threadId: string, from?: "inbox") {
  return {
    to: "/projects/$projectId/threads/$threadId/receipt",
    params: { projectId, threadId },
    search: from ? { from } : {},
  } as const;
}
