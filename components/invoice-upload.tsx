"use client";

import { useState } from "react";
import { PAGE_ACCEPT, preparePage } from "./photo-input";

/** The "Add an invoice" form: PDF, a photo from the library, or the phone's camera. Shows that it is working. */
export function InvoiceUpload({
  action,
  readerOn,
  classes,
}: {
  action: string;
  readerOn: boolean;
  classes: { card: string; input: string; button: string; secondary: string };
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);

  async function onChange(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    setPreparing(true);
    setNote(await preparePage(input));
    setPreparing(false);
  }

  return (
    <form action={action} method="post" encType="multipart/form-data" onSubmit={() => setBusy(true)} className={`${classes.card} flex flex-col gap-3`}>
      <h2 className="font-semibold">Add an invoice</h2>
      <p className="text-sm opacity-70">
        {readerOn
          ? "Upload the supplier's PDF, or take a photo of the invoice. It is read for you, then checked. Reading takes up to a minute."
          : "Upload the supplier's PDF or take a photo to keep with the invoice, then type in the lines. (Automatic reading is not switched on yet.)"}
      </p>
      <input type="file" name="file" accept={PAGE_ACCEPT} onChange={onChange} className={classes.input} />
      {note ? <span className="text-sm text-green-700 dark:text-green-400">{note}</span> : null}
      <button type="submit" disabled={busy || preparing} className={classes.button}>
        {busy ? (readerOn ? "Reading the invoice… up to a minute" : "Adding…") : "Add invoice"}
      </button>
      {busy ? (
        <p role="status" className="text-sm opacity-70">
          Keep this page open. It moves on by itself when the invoice is ready.
        </p>
      ) : (
        <p className="text-xs opacity-70">No file? Tap Add invoice with nothing chosen to type one in.</p>
      )}
    </form>
  );
}
