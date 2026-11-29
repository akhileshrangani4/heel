import {
  type ApprovalRequestProps,
  type ApprovalRequestView,
  approvalRequest,
} from "../../src/web/ui/approval-request.ts";
import { NOW } from "../../src/web/ui/preview/fixtures.ts";
import { dom, type UiDocument, type UiElement } from "../helpers/dom.ts";

export const DECIDE = { handler: "decideApproval" } as const;

export function render(
  request: ApprovalRequestView,
  over: Partial<ApprovalRequestProps> = {},
): UiDocument {
  return dom(
    approvalRequest({
      now: NOW,
      load: { ok: true, request },
      pause: null,
      onDecide: DECIDE,
      ...over,
    }),
  );
}

export const button = (doc: UiDocument, intent: string): UiElement | null =>
  doc.querySelector(`button[data-heel-ceremony="${intent}"]`);

/** The email body as the page holds it: the first lines plus the folded rest, rejoined. */
export const bodyText = (doc: UiDocument) =>
  [...doc.querySelectorAll(".ap-mail pre.body")].map((p) => p.textContent ?? "").join("\n");
