"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";

/** The business's own logo (a data URL), for quotations, work orders and statements. */
export function useOrgLogo(): string | null {
  const { org, orgId } = useSession();
  const q = useQuery({
    queryKey: ["org-logo", orgId],
    queryFn: () => api.orgLogo(),
    enabled: !!org?.has_logo,
    staleTime: 10 * 60_000,
  });
  return org?.has_logo ? (q.data?.data_url ?? null) : null;
}

const MAX_BYTES = 300 * 1024;

/** Read an image file and shrink it so it fits the 300 KB limit (PNG, or WebP if needed). */
export async function logoFromFile(file: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error("Choose a PNG, JPG or WebP image");
  const src = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("Could not read that file"));
    r.readAsDataURL(file);
  });
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error("That file is not a readable image"));
    i.src = src;
  });
  const scale = Math.min(1, 900 / img.width, 400 / img.height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
  for (const [type, quality] of [["image/png", undefined], ["image/webp", 0.92], ["image/webp", 0.8]] as const) {
    const out = canvas.toDataURL(type, quality);
    if (out.startsWith(`data:${type}`) && (out.length * 3) / 4 < MAX_BYTES) return out;
  }
  throw new Error("That image is too large. Try a smaller logo file.");
}
