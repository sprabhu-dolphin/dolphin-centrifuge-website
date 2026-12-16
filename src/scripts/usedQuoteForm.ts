// Submission path for the quote form on the used Alfa Laval page. Only the
// visitor's Send Quote Request button submits. The WebMCP prepare tool fills the
// visible fields and marks the form so that send carries agent attribution.
import {
  AGENT_CHANNEL,
  USED_QUOTE_ATTRIBUTION_NAME,
  USED_QUOTE_FORM_ID,
  buildUsedQuoteFields,
  usedQuoteLeadDetail,
  validateUsedQuote,
  withAgentAttribution,
} from '../lib/usedQuote.mjs';

export type UsedQuoteInput = Record<string, string | undefined>;
export type UsedQuoteResult = { status: string; submitted: boolean; message: string };

const VISIBLE_FIELDS = ['name', 'company', 'email', 'phone', 'fluid', 'flowRate',
  'country', 'preferredContact', 'modelInterest', 'details'] as const;
export const REQUIRED_FIELDS = ['name', 'company', 'email', 'phone', 'fluid'] as const;
const browser = globalThis as any;

export function usedQuoteForm(): HTMLFormElement | null {
  return (document.getElementById?.(USED_QUOTE_FORM_ID) as HTMLFormElement | null) ?? null;
}

function control(form: HTMLFormElement, name: string) {
  return form.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[name="${name}"]`);
}

function showMessage(form: HTMLFormElement, kind: 'error' | 'success', message: string) {
  const error = form.querySelector<HTMLElement>('[data-quote-error]');
  const success = form.querySelector<HTMLElement>('[data-quote-success]');
  if (error) {
    error.textContent = kind === 'error' ? message : '';
    error.hidden = kind !== 'error';
  }
  if (success) {
    success.textContent = kind === 'success' ? message : '';
    success.hidden = kind !== 'success';
  }
  (kind === 'error' ? error : success)?.scrollIntoView?.({ block: 'center' });
}

export function readVisibleInput(form: HTMLFormElement): UsedQuoteInput {
  return Object.fromEntries(VISIBLE_FIELDS.map((name) => [name, control(form, name)?.value ?? '']));
}

/** Copy supplied values into the visible inputs so the visitor sees what is sent. */
export function fillVisibleForm(form: HTMLFormElement, input: UsedQuoteInput) {
  for (const name of VISIBLE_FIELDS) {
    const field = control(form, name);
    if (!field || typeof input[name] !== 'string') continue;
    field.value = input[name] as string;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

/** Fields a visitor still has to fill before sending. */
export function missingFields(form: HTMLFormElement): string[] {
  return REQUIRED_FIELDS.filter((name) => !control(form, name)?.value.trim());
}

export async function submitUsedQuote(
  form: HTMLFormElement,
  input: UsedQuoteInput,
  channel: 'form' | typeof AGENT_CHANNEL,
): Promise<UsedQuoteResult> {
  if (form.dataset.pending === 'true') {
    return { status: 'pending', submitted: false, message: 'A quote request from this page is already being sent.' };
  }
  const invalid = validateUsedQuote(input);
  if (invalid) {
    showMessage(form, 'error', invalid);
    return { status: 'invalid_input', submitted: false, message: invalid };
  }
  const token = control(form, 'cf-turnstile-response')?.value ?? '';
  // A missing check never blocks the request (owner ruling 2026-12-16): the second press sends anyway, marked SUSPECT.
  if (!token && form.dataset.verifyAsked !== 'true') {
    form.dataset.verifyAsked = 'true';
    const message = 'Complete the security verification in the quote form. If it will not load, press the button again and your request will still reach us.';
    showMessage(form, 'error', message);
    form.querySelector('.dolphin-turnstile')?.scrollIntoView?.({ block: 'center' });
    return { status: 'verification_required', submitted: false, message };
  }

  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  form.dataset.pending = 'true';
  if (button) button.disabled = true;
  try {
    browser.dolphinAttribution?.markFormSubmit?.(USED_QUOTE_ATTRIBUTION_NAME);
    const payload = new FormData();
    payload.append('bot-field', control(form, 'bot-field')?.value ?? '');
    for (const [key, value] of buildUsedQuoteFields(input, { channel, pagePath: location.pathname })) payload.append(key, value);
    payload.append('cf-turnstile-response', token);
    const attribution = typeof browser.dolphinGetAttributionForForm === 'function'
      ? browser.dolphinGetAttributionForForm(USED_QUOTE_ATTRIBUTION_NAME)
      : JSON.stringify({ form_name: USED_QUOTE_ATTRIBUTION_NAME });
    payload.append('dolphin_attribution', channel === AGENT_CHANNEL ? withAgentAttribution(attribution) : attribution);

    const response = await fetch(form.dataset.endpoint as string, { method: 'POST', body: payload });
    let result: any = {};
    let parsed = false;
    try { result = await response.json(); parsed = true; } catch {}
    // Not the Worker's normal answer (for example a Cloudflare error page): the request may not have been received.
    if (!parsed || response.status >= 500 || response.status === 429) throw new Error('not_confirmed');
    if (!response.ok || !result.success) {
      const message = result.error || 'The request could not be confirmed. Please call (248) 522-2573.';
      showMessage(form, 'error', message);
      return { status: 'unconfirmed', submitted: false, message };
    }
    // A SUSPECT request is saved and emailed but is not counted as a lead conversion (owner ruling 2026-12-16).
    if (!result.suspect) browser.dispatchEvent?.(new CustomEvent('dolphin:generate-lead', { detail: usedQuoteLeadDetail(input, channel, result) }));
    form.reset();
    delete form.dataset.agentPrepared;
    const message = 'Received. An engineer will reply within a few business days. This is a quote request, not an order.';
    showMessage(form, 'success', message);
    return { status: 'submitted', submitted: true, message };
  } catch {
    const message = 'Your request could not be sent online just now. Please call (248) 522-2573 or email sales@dolphincentrifuge.com; your details are still in the form.';
    showMessage(form, 'error', message);
    (browser as any).dolphinFormFallback?.show?.(form, { phone: '(248) 522-2573', phoneHref: 'tel:+12485222573', email: 'sales@dolphincentrifuge.com', subject: 'Used centrifuge quote request from the website' });
    return { status: 'unconfirmed', submitted: false, message };
  } finally {
    delete form.dataset.verifyAsked;
    delete form.dataset.pending;
    if (button) button.disabled = false;
    const widget = form.querySelector<HTMLElement>('.dolphin-turnstile');
    if (browser.turnstile && widget?.dataset.widgetId) browser.turnstile.reset(widget.dataset.widgetId);
  }
}

export function initUsedQuoteForm() {
  const form = usedQuoteForm();
  if (!form || form.dataset.ready === 'true') return;
  form.dataset.ready = 'true';
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void submitUsedQuote(form, readVisibleInput(form), form.dataset.agentPrepared === 'true' ? AGENT_CHANNEL : 'form');
  });
}
