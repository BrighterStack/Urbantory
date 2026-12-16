"use client";

import { useState } from "react";

const MAX_SIDE = 1600;
/** A page that will be read (an invoice, a price list) keeps more detail than a door photo. */
const MAX_PAGE_SIDE = 2400;

/** Make a phone photo small enough to send quickly on a weak signal. Also turns iPhone HEIC photos into JPG. */
async function shrink(file: File, maxSide = MAX_SIDE): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", maxSide > MAX_SIDE ? 0.85 : 0.8));
  if (!blob) throw new Error("could not shrink");
  return new File([blob], "photo.jpg", { type: "image/jpeg" });
}

/** A photo picker for a form. On a phone it offers the camera or the photo library; on a computer, a file. */
export function PhotoInput({ name, label }: { name: string; label: string }) {
  const [note, setNote] = useState<string | null>(null);

  async function onChange(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    const file = input.files?.[0];
    if (!file) return setNote(null);
    try {
      const small = await shrink(file);
      const swap = new DataTransfer();
      swap.items.add(small);
      input.files = swap.files;
      setNote(`Photo added (${Math.max(1, Math.round(small.size / 1024))} KB).`);
    } catch {
      setNote("Photo added.");
    }
  }

  return (
    <label className="flex flex-col gap-1 text-xs font-medium">
      {label}
      <input name={name} type="file" accept="image/*" onChange={onChange} className="text-sm font-normal" />
      {note ? <span className="font-normal text-green-700 dark:text-green-400">{note}</span> : null}
    </label>
  );
}

/** What a "PDF or photo" picker offers: on a phone this gives Take Photo, Photo Library and Files. */
export const PAGE_ACCEPT = "application/pdf,image/*";

const isPhotoFile = (file: File) => file.type.startsWith("image/") || /\.(heic|heif|jpe?g|png|webp)$/i.test(file.name);

/** One page of a batch, ready to send: a photo is made smaller (and a JPG) but keeps its name; anything else is left alone. */
export async function shrinkPage(file: File): Promise<File> {
  if (!isPhotoFile(file)) return file;
  try {
    const small = await shrink(file, MAX_PAGE_SIDE);
    return new File([small], `${file.name.replace(/\.[^.]+$/, "") || "photo"}.jpg`, { type: small.type });
  } catch {
    return file;
  }
}

/**
 * For a file picker that takes a page to be read. If a photo was chosen it is made smaller (and
 * turned into a JPG) before it is sent; PDFs and spreadsheets are left alone. Returns a short note.
 */
export async function preparePage(input: HTMLInputElement): Promise<string | null> {
  const file = input.files?.[0];
  if (!file) return null;
  if (!isPhotoFile(file)) return file.name;
  try {
    const small = await shrink(file, MAX_PAGE_SIDE);
    const swap = new DataTransfer();
    swap.items.add(small);
    input.files = swap.files;
    return `Photo added (${Math.max(1, Math.round(small.size / 1024))} KB).`;
  } catch {
    return "Photo added.";
  }
}

/** A picker for a PDF or a photo of a page, for a form: camera, photo library or a file. Photos are made smaller before sending. */
export function PageInput({ name, label, className }: { name: string; label: string; className?: string }) {
  const [note, setNote] = useState<string | null>(null);
  return (
    <label className="flex flex-col gap-1 text-xs font-medium">
      {label}
      <input
        name={name}
        type="file"
        required
        accept={PAGE_ACCEPT}
        onChange={async (e) => {
          const input = e.currentTarget;
          setNote(await preparePage(input));
        }}
        className={className ?? "text-sm font-normal"}
      />
      {note ? <span className="font-normal text-green-700 dark:text-green-400">{note}</span> : null}
    </label>
  );
}
