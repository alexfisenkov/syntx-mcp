import type { JSONRPCMessage, MessageExtraInfo } from "@modelcontextprotocol/sdk/types.js";
import type { Transport, TransportSendOptions } from "@modelcontextprotocol/sdk/shared/transport.js";
import { reconcileRequired } from "./owner-reconcile-flag.js";

/**
 * Paid-call fuse inside the owner process — the same protection whether the owner runs behind the HTTPS gateway or as
 * a local stdio server. It sits on the owner's MCP transport, so it sees every tools/list result (readOnlyHint) and
 * every tools/call with its response:
 *   - while the profile's reconcile flag exists, paid calls (readOnlyHint !== true, or never listed) are answered with
 *     OUTCOME_UNKNOWN without reaching any tool;
 *   - paid calls still in flight, or any paid result mentioning OUTCOME_UNKNOWN, are recorded process-wide; the profile
 *     lease writes the reconcile flag on release while such work exists (private-owner-generation-profile.ts).
 */
const activity = { inFlight: new Map<string | number, string>(), unknownSeen: false };

export function ownerPaidWorkUnsettled(): boolean { return activity.inFlight.size > 0 || activity.unknownSeen; }
/** Test isolation only. */
export function resetOwnerPaidActivity(): void { activity.inFlight.clear(); activity.unknownSeen = false; }

export const OWNER_PAID_FUSE_MESSAGE = "OUTCOME_UNKNOWN: a previous owner run ended with paid work of unknown outcome. No call was dispatched. "
  + "Reconcile with read-only tools; the operator then runs `syntx-mcp-https reconciled`.";

type Id = string | number;
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function withOwnerPaidFuse(transport: Transport, profileDirectory: string): Transport {
  const readOnly = new Map<string, boolean>();
  const listRequests = new Set<Id>();
  const decorated: Transport = {
    start: () => transport.start(),
    close: () => transport.close(),
    async send(message: JSONRPCMessage, options?: TransportSendOptions) {
      observeOutgoing(message);
      await transport.send(message, options);
    }
  };
  const observeOutgoing = (message: JSONRPCMessage) => {
    if (!("id" in message) || message.id === undefined || message.id === null) return;
    const id = message.id as Id;
    const result = "result" in message ? message.result : undefined;
    if (listRequests.delete(id) && record(result) && Array.isArray(result.tools)) {
      for (const tool of result.tools) {
        if (record(tool) && typeof tool.name === "string") {
          readOnly.set(tool.name, record(tool.annotations) && tool.annotations.readOnlyHint === true);
        }
      }
    }
    if (activity.inFlight.has(id)) {
      activity.inFlight.delete(id);
      if (/OUTCOME_UNKNOWN/u.test(JSON.stringify(message))) activity.unknownSeen = true;
    }
  };
  const refuse = (id: Id) => transport.send({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: OWNER_PAID_FUSE_MESSAGE }] } } as JSONRPCMessage);
  transport.onmessage = <T extends JSONRPCMessage>(message: T, extra?: MessageExtraInfo) => {
    if ("method" in message && "id" in message && message.id !== undefined && message.id !== null) {
      const id = message.id as Id;
      if (message.method === "tools/list") listRequests.add(id);
      if (message.method === "tools/call") {
        const params = (message as { params?: unknown }).params;
        const name = record(params) && typeof params.name === "string" ? params.name : "";
        const paid = readOnly.get(name) !== true;
        if (paid && reconcileRequired(profileDirectory)) { void refuse(id).catch((error: Error) => decorated.onerror?.(error)); return; }
        if (paid) activity.inFlight.set(id, name);
      }
    }
    decorated.onmessage?.(message, extra);
  };
  transport.onclose = () => decorated.onclose?.();
  transport.onerror = (error) => decorated.onerror?.(error);
  if ("sessionId" in transport) Object.defineProperty(decorated, "sessionId", { enumerable: true, get: () => transport.sessionId });
  if (transport.setProtocolVersion !== undefined) decorated.setProtocolVersion = (version) => transport.setProtocolVersion?.(version);
  return decorated;
}
