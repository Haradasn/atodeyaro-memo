import type { OutboxOp } from "./outbox";

/** Server errors that mean "this will never work": retrying would only block the queue. */
export const PERMANENT = new Set([400, 404, 409, 422]);

/** Sends one queued status change (with its original finish time, if it has one). Shared by the home and history screens. */
export function patchStatus(op: Extract<OutboxOp, { kind: "status" }>): Promise<Response> {
  return fetch(`/api/memos/${op.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(op.closedAt ? { status: op.status, closedAt: op.closedAt } : { status: op.status }),
  });
}
