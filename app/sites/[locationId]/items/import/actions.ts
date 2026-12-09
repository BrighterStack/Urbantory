"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth/session";
import { parseCatalogImport, type ImportProblem } from "@/lib/catalog/import";
import { UserError, importCatalog, isUuid, type ImportSummary } from "@/lib/data";
import { asUser } from "@/lib/db";

export type ImportState = {
  error?: string;
  checked?: { ready: number; problems: ImportProblem[]; warnings: ImportProblem[]; unknownColumns: string[] };
  done?: ImportSummary & { skipped: number };
} | null;

const MAX_BYTES = 1_000_000;

/** "check" only reads the file and reports. "import" saves the good rows as the signed-in person. */
export async function importCatalogAction(_prev: ImportState, form: FormData): Promise<ImportState> {
  const user = await requireUser();
  const locationId = String(form.get("locationId") ?? "");
  if (!isUuid(locationId)) return { error: "Site not found." };
  const file = form.get("file");
  const pasted = String(form.get("pasted") ?? "");
  let text = pasted;
  if (file instanceof File && file.size > 0) {
    if (file.size > MAX_BYTES) return { error: "That file is too big. Split it and import it in parts." };
    text = await file.text();
  }
  if (!text.trim()) return { error: "Choose a file, or paste the rows." };
  if (text.length > MAX_BYTES) return { error: "That is too much at once. Split it and import it in parts." };

  const parsed = parseCatalogImport(text);
  const checked = { ready: parsed.rows.length, problems: parsed.problems.slice(0, 100), warnings: parsed.warnings.slice(0, 100), unknownColumns: parsed.unknownColumns };
  if (form.get("mode") !== "import") return { checked };
  if (parsed.rows.length === 0) return { checked, error: "No rows are ready to import." };

  try {
    const done = await asUser(user.id, (q) => importCatalog(q, locationId, parsed.rows));
    revalidatePath(`/sites/${locationId}`, "layout");
    return { checked, done: { ...done, skipped: parsed.problems.length } };
  } catch (err) {
    if (err instanceof UserError) return { checked, error: err.message };
    if (err instanceof Error && err.message.includes("row-level security")) return { checked, error: "Only a buyer, manager or admin can import the catalog." };
    console.error("Catalog import failed:", err instanceof Error ? err.message : "unknown");
    return { checked, error: "The import did not work and nothing was saved. Please try again." };
  }
}
