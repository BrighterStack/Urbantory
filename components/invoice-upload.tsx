"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { PAGE_ACCEPT, preparePage, shrinkPage } from "./photo-input";

type Problem = { name: string; why: string };

/**
 * The "Add invoices" form. One PDF or photo is read while you wait and opens when it is ready.
 * Several are sent one by one, then read by the server while the person does something else.
 */
export function InvoiceUpload({
  action,
  batchAction,
  maxBatch,
  readerOn,
  classes,
}: {
  action: string;
  batchAction: string;
  maxBatch: number;
  readerOn: boolean;
  classes: { card: string; input: string; button: string; secondary: string };
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [count, setCount] = useState(0);
  const [sent, setSent] = useState<number | null>(null);
  const [problems, setProblems] = useState<Problem[]>([]);

  // Leaving while files are still being sent would lose the rest of them.
  useEffect(() => {
    if (sent === null) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [sent]);

  async function onChange(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    const n = input.files?.length ?? 0;
    setCount(n);
    setProblems([]);
    if (n > 1) return setNote(n > maxBatch ? `${n} files chosen. ${maxBatch} at most in one go: choose fewer.` : `${n} files chosen.`);
    setPreparing(true);
    setNote(await preparePage(input));
    setPreparing(false);
  }

  async function sendAll(form: HTMLFormElement) {
    const files = [...(form.elements.namedItem("file") as HTMLInputElement).files!];
    const failed: Problem[] = [];
    setSent(0);
    for (const [i, file] of files.entries()) {
      try {
        const body = new FormData();
        body.set("file", await shrinkPage(file));
        const res = await fetch(batchAction, { method: "POST", body });
        // Only the server's own "ok" counts. A signed-out person is sent to the sign-in page, which also answers "fine".
        const answer = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
        if (answer?.ok !== true) failed.push({ name: file.name, why: answer?.error ?? (res.redirected ? "You are signed out. Sign in and add it again." : "Could not be sent.") });
      } catch {
        failed.push({ name: file.name, why: "Could not be sent. Check the connection." });
      }
      setSent(i + 1);
    }
    form.reset();
    setSent(null);
    setCount(0);
    setProblems(failed);
    const good = files.length - failed.length;
    setNote(good ? `${good} invoice${good === 1 ? "" : "s"} sent. You can leave this page.` : null);
    router.refresh();
  }

  const many = count > 1;
  return (
    <form
      action={action}
      method="post"
      encType="multipart/form-data"
      onSubmit={(e) => {
        // Count the files themselves: they may have been chosen before this script was ready.
        const n = (e.currentTarget.elements.namedItem("file") as HTMLInputElement).files?.length ?? 0;
        if (n < 2) return setBusy(true);
        e.preventDefault();
        setCount(n);
        if (n > maxBatch) return setNote(`${n} files chosen. ${maxBatch} at most in one go: choose fewer.`);
        void sendAll(e.currentTarget);
      }}
      className={`${classes.card} flex flex-col gap-3`}
    >
      <h2 className="font-semibold">Add invoices</h2>
      <p className="text-sm opacity-70">
        {readerOn
          ? "Choose one or many: PDFs, or photos of the invoices. They are read for you, then checked."
          : "Choose one or many: PDFs or photos to keep with the invoices, then type in the lines. (Automatic reading is not switched on yet.)"}
      </p>
      <input type="file" name="file" multiple accept={PAGE_ACCEPT} disabled={sent !== null} onChange={onChange} className={classes.input} />
      {note ? <span className="text-sm text-green-700 dark:text-green-400">{note}</span> : null}
      {problems.length ? (
        <ul role="alert" className="flex flex-col gap-1 text-sm text-red-700 dark:text-red-400">
          {problems.map((p, i) => (
            <li key={i}>
              <span className="font-medium">{p.name}</span>: {p.why}
            </li>
          ))}
        </ul>
      ) : null}
      <button type="submit" disabled={busy || preparing || sent !== null || count > maxBatch} className={classes.button}>
        {sent !== null ? `Sending ${Math.min(sent + 1, count)} of ${count}…` : busy ? (readerOn ? "Reading the invoice… up to a minute" : "Adding…") : many ? `Add ${count} invoices` : "Add invoice"}
      </button>
      {sent !== null ? (
        <p role="status" className="text-sm opacity-70">
          Keep this page open until they are all sent. The reading goes on by itself afterwards.
        </p>
      ) : busy ? (
        <p role="status" className="text-sm opacity-70">
          Keep this page open. It moves on by itself when the invoice is ready.
        </p>
      ) : (
        <p className="text-xs opacity-70">No file? Tap Add invoice with nothing chosen to type one in.</p>
      )}
    </form>
  );
}

/** Asks for the latest list every few seconds while files are still being read. Draws nothing. */
export function RefreshWhile({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, 5000);
    return () => clearInterval(timer);
  }, [active, router]);
  return null;
}
