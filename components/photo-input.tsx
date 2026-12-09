"use client";

import { useState } from "react";

const MAX_SIDE = 1600;

/** Make a phone photo small enough to send quickly on a weak signal. */
async function shrink(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.8));
  if (!blob) throw new Error("could not shrink");
  return new File([blob], "photo.jpg", { type: "image/jpeg" });
}

/** A "take a photo" button for a form. Opens the camera on a phone; the photo is sent with the form. */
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
      <input name={name} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={onChange} className="text-sm font-normal" />
      {note ? <span className="font-normal text-green-700 dark:text-green-400">{note}</span> : null}
    </label>
  );
}
