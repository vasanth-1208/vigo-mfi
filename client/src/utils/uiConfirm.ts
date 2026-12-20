export type UiConfirmTone = 'danger' | 'warning' | 'success' | 'info';

export interface UiConfirmOptions {
  title: string;
  subtitle?: string;
  message: string;
  details?: string;
  tone?: UiConfirmTone;
  confirmLabel?: string;
  cancelLabel?: string;
}

export interface UiAlertOptions {
  title?: string;
  subtitle?: string;
  message: string;
  details?: string;
  tone?: UiConfirmTone;
  okLabel?: string;
}

export interface UiPromptOptions extends UiConfirmOptions {
  inputLabel: string;
  inputType?: 'text' | 'date' | 'textarea';
  defaultValue?: string;
  placeholder?: string;
  required?: boolean;
}

export type UiDialogRequest =
  | ({ kind: 'confirm' } & UiConfirmOptions)
  | ({ kind: 'alert' } & UiAlertOptions)
  | ({ kind: 'prompt' } & UiPromptOptions);

export type UiDialogResult =
  | { kind: 'confirm'; accepted: boolean }
  | { kind: 'alert' }
  | { kind: 'prompt'; value: string | null };

let dialogHandler: ((req: UiDialogRequest) => Promise<UiDialogResult>) | null = null;

export function setUiDialogHandler(
  handler: ((req: UiDialogRequest) => Promise<UiDialogResult>) | null
): void {
  dialogHandler = handler;
}

function inferAlertMetadata(rawMsg: string): { title: string; tone: UiConfirmTone } {
  const msg = String(rawMsg || '').trim();
  if (/handover rejected/i.test(msg)) {
    return { title: 'Handover Rejected', tone: 'warning' };
  }
  if (/\b(failed|unable to|could not|error)\b/i.test(msg)) {
    return { title: 'Action Failed', tone: 'danger' };
  }
  if (/\b(invalid|overlap|overlapping|gap in|must match|must equal|must be|earlier than|digits)\b/i.test(msg)) {
    return { title: 'Check Required', tone: 'danger' };
  }
  if (/\b(cannot be altered|already approved|must be approved|offline|still offline|only field collection|please|select|mandatory|required|must be different|at least|enter valid|connect to internet)\b/i.test(msg)) {
    return { title: 'Notice', tone: 'warning' };
  }
  if (/\b(successfully|saved|approved|recorded|updated|deleted|transferred|paid and booked|merged|realigned|submitted)\b/i.test(msg)) {
    return { title: 'Success', tone: 'success' };
  }
  return { title: 'Notice', tone: 'info' };
}

/**
 * Displays a styled React alert/notice card modal instead of browser window.alert().
 */
export function uiAlert(optsOrMessage: UiAlertOptions | string): Promise<void> {
  const opts: UiAlertOptions =
    typeof optsOrMessage === 'string'
      ? { message: optsOrMessage }
      : optsOrMessage;
  const inferred = inferAlertMetadata(opts.message);
  const payload: UiDialogRequest = {
    kind: 'alert',
    title: opts.title || inferred.title,
    subtitle: opts.subtitle,
    message: opts.message || 'Done.',
    details: opts.details,
    tone: opts.tone || inferred.tone,
    okLabel: opts.okLabel || 'OK'
  };

  if (dialogHandler) {
    return dialogHandler(payload).then(() => undefined);
  }
  if (typeof window !== 'undefined' && typeof window.alert === 'function') {
    window.alert(opts.message);
  }
  return Promise.resolve();
}

/**
 * Displays a styled React confirmation card modal instead of browser window.confirm().
 */
export async function uiConfirm(opts: UiConfirmOptions): Promise<boolean> {
  if (dialogHandler) {
    const res = await dialogHandler({ kind: 'confirm', ...opts });
    return res.kind === 'confirm' ? res.accepted : false;
  }
  if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
    return window.confirm(opts.details ? `${opts.message}\n\n${opts.details}` : opts.message);
  }
  return false;
}

/**
 * Displays a styled React input prompt card modal instead of browser window.prompt().
 */
export async function uiPrompt(opts: UiPromptOptions): Promise<string | null> {
  if (dialogHandler) {
    const res = await dialogHandler({ kind: 'prompt', ...opts });
    return res.kind === 'prompt' ? res.value : null;
  }
  if (typeof window !== 'undefined' && typeof window.prompt === 'function') {
    return window.prompt(opts.message, opts.defaultValue ?? '');
  }
  return null;
}
