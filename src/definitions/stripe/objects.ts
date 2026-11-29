import { NotFoundError } from "../tool-table.ts";
import type { StripeClient } from "./client.ts";

/**
 * What heel reads out of Stripe's objects: the values a rule is keyed on, read
 * only when Stripe sent the type they must have, and the shape a tool shows.
 */

export interface Box {
  client: StripeClient;
}

export function str(v: unknown): string | null {
  if (typeof v === "string") return v;
  return null;
}

export function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isSafeInteger(v)) return v;
  return null;
}

export function customerOf(v: unknown): string | null {
  if (typeof v === "string") return v;
  return str((v as { id?: unknown } | null)?.id);
}

export async function customerExists(box: Box, customer: string, signal: AbortSignal) {
  const c = await box.client.request("GET", `/v1/customers/${customer}`, {}, signal);
  if (c["id"] !== customer || c["deleted"] === true) throw new NotFoundError(customer);
}

export const shownPayment = (p: Record<string, unknown>) => ({
  id: p["id"],
  amount: p["amount"],
  amount_received: p["amount_received"] ?? null,
  currency: p["currency"],
  status: p["status"],
  customer: customerOf(p["customer"]),
  description: p["description"] ?? null,
});

export function shownPayments(data: unknown): ReturnType<typeof shownPayment>[] {
  if (!Array.isArray(data)) return [];
  return (data as Record<string, unknown>[]).map(shownPayment);
}
