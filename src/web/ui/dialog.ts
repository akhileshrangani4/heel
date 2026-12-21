import { type Child, type Html, html, trusted } from "./html.ts";
import { X_ICON } from "./icons.ts";
import { type FormTarget, postForm } from "./layout.ts";
import { btn } from "./shadcn/button.ts";

/**
 * A shadcn-style dialog on the browser's own <dialog>: a button opens it
 * (showModal, so focus is trapped and Escape closes it), a close button and a
 * click on the backdrop close it. With no script the button does nothing, so
 * pages that need to work without script link to an anchor in `fallbackHref`.
 */
export function dialogTrigger(props: { dialogId: string; label: Child; className?: string }): Html {
  return html`<button type="button" class="${props.className ?? btn()}" aria-haspopup="dialog" aria-controls="${props.dialogId}" onclick="document.getElementById('${props.dialogId}').showModal()">${props.label}</button>`;
}

export function dialog(props: {
  id: string;
  title: string;
  description?: Child;
  body: Html;
  /** Wider for grids (the service picker). */
  wide?: boolean;
}): Html {
  const titleId = `${props.id}-title`;
  return html`<dialog id="${props.id}" class="ui-dialog${props.wide === true && " ui-dialog-wide"}" aria-labelledby="${titleId}" onclick="if (event.target === this) this.close()">
    <div class="ui-dialog-panel">
      <div class="ui-dialog-head">
        <h2 id="${titleId}" class="ui-dialog-title">${props.title}</h2>
        <button type="button" class="${btn("ghost", "icon-sm")} ui-dialog-close" aria-label="Close" onclick="this.closest('dialog').close()">${trusted(X_ICON)}</button>
      </div>
      ${props.description !== undefined && html`<p class="ui-dialog-desc muted">${props.description}</p>`}
      ${props.body}
    </div>
  </dialog>`;
}

/**
 * A destructive button that asks first, in heel's own dialog rather than the
 * browser's confirm(). The dialog posts the same form the button did. Cancel
 * is a `method="dialog"` form, so it closes with no script, and it has focus
 * when the dialog opens, so Enter or a slip doesn't delete anything.
 */
export function confirmDialog(props: {
  id: string;
  /** The button that opens the dialog. */
  label: Child;
  title: string;
  description: Child;
  target: FormTarget;
  /** The destructive button inside the dialog. */
  confirmLabel: Child;
}): Html {
  return html`${dialogTrigger({ dialogId: props.id, label: props.label, className: btn("danger") })}
    ${dialog({
      id: props.id,
      title: props.title,
      description: props.description,
      body: html`<div class="ui-dialog-actions">
        <form method="dialog"><button type="submit" class="${btn("outline")}" autofocus>Cancel</button></form>
        ${postForm(props.target, {}, html`<button type="submit" class="${btn("danger")}">${props.confirmLabel}</button>`)}
      </div>`,
    })}`;
}
