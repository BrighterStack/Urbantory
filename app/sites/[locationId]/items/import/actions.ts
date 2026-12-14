"use server";

import { claimRead } from "@/lib/read-cap";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth/session";
import { parseCatalogImport, type ImportProblem } from "@/lib/catalog/import";
import { UserError, importCatalog, isUuid, type ImportSummary } from "@/lib/data";
import { catalogReadToCsv, catalogReaderConfigured, readCatalog } from "@/lib/catalog/read";
import { asUser, can, getSite } from "@/lib/db";
import { MAX_READABLE_BYTES, READABLE_TYPES, readableType } from "@/lib/upload";

export type ImportState = {
  error?: string;
  /** Rows read from a photo or PDF, as spreadsheet text, for the person to look over and correct. */
  readText?: string;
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
  let readText: string | undefined;
  if (file instanceof File && file.size > 0) {
    const isPicture = READABLE_TYPES.some((t) => t === file.type) || file.type.startsWith("image/") || /\.(pdf|jpe?g|png|webp|heic|heif)$/i.test(file.name);
    if (isPicture) {
      // A photo or PDF of a price list: read it, then show the rows so a person checks them. Never imported unseen.
      if (file.size > MAX_READABLE_BYTES) return { error: "That file is too big (9 MB at most)." };
      const site = await asUser(user.id, (q) => getSite(q, locationId));
      if (!site || !can(site, "buyer", "manager", "admin")) return { error: "Only a buyer, manager or admin can import the catalog." };
      const bytes = Buffer.from(await file.arrayBuffer());
      const type = readableType(file.type, bytes);
      if (!type) return { error: "That file could not be used. Upload a spreadsheet saved as CSV, a PDF, or take a photo." };
      if (site.isDemo) return { error: "Reading photos and PDFs is switched off in demo mode. Paste the rows instead." };
      if (!catalogReaderConfigured()) return { error: "Reading photos and PDFs is not switched on yet. Save the list as CSV, or paste the rows." };
      if (!(await asUser(user.id, (q) => claimRead(q, locationId, "catalog")))) {
        return { error: "Today's limit for reading photos and PDFs has been reached. Paste the rows instead." };
      }
      const read = await readCatalog(bytes, type);
      if (!read) return { error: "That could not be read. Try a clearer photo, or paste the rows." };
      if (!read.is_list || read.rows.length === 0) return { error: "That does not look like a product list." };
      text = readText = catalogReadToCsv(read);
    } else {
      if (file.size > MAX_BYTES) return { error: "That file is too big. Split it and import it in parts." };
      text = await file.text();
    }
  }
  if (!text.trim()) return { error: "Choose a file, or paste the rows." };
  if (text.length > MAX_BYTES) return { error: "That is too much at once. Split it and import it in parts." };

  const parsed = parseCatalogImport(text);
  const checked = { ready: parsed.rows.length, problems: parsed.problems.slice(0, 100), warnings: parsed.warnings.slice(0, 100), unknownColumns: parsed.unknownColumns };
  // Rows that came from a photo are only ever shown for checking on this pass.
  if (readText) return { checked, readText };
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
