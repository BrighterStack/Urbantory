"use server";

import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { asServer, asUser } from "@/lib/db";
import { emailConfigured, isEmail, sendEmail } from "@/lib/email";
import { bunosTarget, isJobName, postToBunos, runJob } from "@/lib/jobs";
import { clearSetting, isGroupAdmin, isSettingName, saveSetting } from "@/lib/settings";
import { ToastError, toastAccess, toastToken } from "@/lib/toast";

const PAGE = "/corp/connections";
const back = (kind: "ok" | "error", message: string): never => redirect(`${PAGE}?${kind}=${encodeURIComponent(message)}`);

/** Every action here is for group admins only, checked against the database as the signed-in person. */
async function admin() {
  const user = await requireUser();
  const allowed = await asUser(user.id, (q) => isGroupAdmin(q));
  if (!allowed) back("error", "Only an admin of every location can change connections.");
  return user;
}

export async function saveSettingAction(form: FormData) {
  const user = await admin();
  const name = String(form.get("name") ?? "");
  const value = String(form.get("value") ?? "");
  if (!isSettingName(name)) return back("error", "Unknown connection.");
  if (!value.trim()) return back("error", "Type or paste the value first.");
  let problem: string | null;
  try {
    problem = await asServer((q) => saveSetting(q, user.id, name, value));
  } catch {
    // Never echo the error: it could carry the value that was typed.
    problem = "That could not be saved. Try again.";
  }
  back(problem ? "error" : "ok", problem ?? "Saved. It is in use from now.");
}

export async function clearSettingAction(form: FormData) {
  const user = await admin();
  const name = String(form.get("name") ?? "");
  if (!isSettingName(name)) return back("error", "Unknown connection.");
  await asServer((q) => clearSetting(q, user.id, name));
  back("ok", "Removed.");
}

export async function sendTestEmailAction() {
  const user = await admin();
  if (!isEmail(user.email)) return back("error", "Your account has no email address to send the test to.");
  if (!(await emailConfigured())) return back("error", "Add the Resend API key and the address to send from first.");
  try {
    await sendEmail({
      to: user.email,
      subject: "Urbantory test email",
      text: "This is a test from Urbantory. If you are reading it, the app can send orders to suppliers by email.",
      fromName: "Urbantory",
    });
  } catch {
    return back("error", "Resend refused the test email. Check the key, and that the sending address is on a domain verified in Resend.");
  }
  back("ok", `Test email sent to ${user.email}. Check your inbox (and spam).`);
}

export async function testBunosAction() {
  await admin();
  const target = await bunosTarget();
  if (!target) return back("error", "Add the BUN OS alerts address and key first.");
  let ok = false;
  try {
    ok = await postToBunos(
      target,
      {
        id: crypto.randomUUID(),
        locationId: "00000000-0000-0000-0000-000000000000",
        locationName: "Test",
        type: "test",
        title: "Test alert from Urbantory",
        payload: { note: "This is a test. Nothing is wrong." },
        createdAt: new Date().toISOString(),
      },
      true,
    );
  } catch {
    ok = false;
  }
  back(ok ? "ok" : "error", ok ? "BUN OS accepted the test alert." : "BUN OS did not accept the test alert. Check the address and the key.");
}

export async function runJobAction(form: FormData) {
  const user = await admin();
  const job = String(form.get("job") ?? "");
  if (!isJobName(job)) return back("error", "Unknown job.");
  const result = await asServer((q) => runJob(q, job, user.id));
  back(result.ok ? "ok" : "error", result.detail);
}

export async function testToastAction() {
  await admin();
  const access = await toastAccess();
  if (!access) return back("error", "Add the Toast API address, client ID and client secret first.");
  try {
    await toastToken(access, true);
  } catch (err) {
    return back("error", err instanceof ToastError ? err.message : "Toast could not be reached. Check the API address.");
  }
  back("ok", "Toast accepted the sign-in. Set each location's Toast restaurant ID under Manage, then run the Toast job below.");
}
