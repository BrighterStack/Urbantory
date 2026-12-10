import { getSetting } from "./settings";

// Sending email through Resend (https://resend.com). Server only. The key is saved on the
// Connections screen (encrypted) or in a Railway variable, never in the repo. Without
// RESEND_API_KEY and ORDERS_FROM_EMAIL nothing is sent and the screens fall back to opening
// the person's own email app.

export async function emailConfigured(): Promise<boolean> {
  return !!(await getSetting("RESEND_API_KEY")) && !!(await getSetting("ORDERS_FROM_EMAIL"));
}

const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
export function isEmail(value: string | null | undefined): value is string {
  return !!value && value.length <= 254 && EMAIL.test(value);
}

export type OutgoingEmail = {
  to: string;
  subject: string;
  text: string;
  /** Where the supplier's reply goes (the buyer), since the sending address is not a mailbox anyone reads. */
  replyTo?: string | null;
  /** The sender's display name, e.g. the site's name. */
  fromName?: string;
  /** Stops a double-click or retry from sending the same message twice. */
  idempotencyKey?: string;
};

/** Sends one email. Returns the mail service's id for it, or throws with a plain reason. */
export async function sendEmail(mail: OutgoingEmail): Promise<string> {
  const key = await getSetting("RESEND_API_KEY");
  const from = await getSetting("ORDERS_FROM_EMAIL");
  if (!key || !from) throw new Error("Email sending is not set up.");
  if (!isEmail(mail.to)) throw new Error("That email address does not look right.");
  const name = (mail.fromName ?? "").replace(/[<>"\r\n]/g, "").trim().slice(0, 80);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      ...(mail.idempotencyKey ? { "Idempotency-Key": mail.idempotencyKey.slice(0, 256) } : {}),
    },
    body: JSON.stringify({
      from: name ? `${name} <${from}>` : from,
      to: [mail.to],
      subject: mail.subject.replace(/[\r\n]+/g, " ").slice(0, 200),
      text: mail.text,
      ...(isEmail(mail.replyTo) ? { reply_to: mail.replyTo } : {}),
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    // The service's reply can name addresses; log the status only.
    console.error("Email send failed with status", res.status);
    throw new Error("The email service refused the message.");
  }
  const body = (await res.json().catch(() => null)) as { id?: unknown } | null;
  return typeof body?.id === "string" ? body.id : "";
}
