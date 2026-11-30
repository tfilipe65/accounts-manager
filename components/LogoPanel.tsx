"use client";

import { useActionState, useState } from "react";
import { uploadLogoAction, removeLogoAction } from "@/lib/actions/logo-actions";

const MAX_W = 800;
const MAX_H = 400;

/** Reads the chosen picture and shrinks it to a sensible size, so what is stored (and printed) is small and sharp. */
function shrink(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, MAX_W / img.width, MAX_H / img.height);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/png")); // PNG keeps a transparent background
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("That file could not be read as a picture."));
    };
    img.src = url;
  });
}

export default function LogoPanel({ logoVersion }: { logoVersion: string | null }) {
  const [state, action, pending] = useActionState(uploadLogoAction, undefined);
  const [preview, setPreview] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  return (
    <div className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-6">
      <p className="text-sm text-neutral-600">
        Your company logo is printed at the top of every printable page of this company: reports, statements and anything saved as PDF. A PNG with a transparent background looks best.
      </p>

      <div className="flex flex-wrap items-center gap-6">
        <div className="flex h-24 w-64 items-center justify-center rounded-md border border-dashed border-line bg-background p-2">
          {preview || logoVersion ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={preview ?? `/logo?v=${logoVersion}`} alt="Company logo" className="max-h-full max-w-full object-contain" />
          ) : (
            <span className="text-xs italic text-neutral-500">No logo yet</span>
          )}
        </div>

        <form action={action} className="flex flex-wrap items-center gap-3">
          <input type="hidden" name="logo" value={preview ?? ""} />
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="text-sm"
            onChange={async (e) => {
              setProblem(null);
              const file = e.target.files?.[0];
              if (!file) return setPreview(null);
              try {
                setPreview(await shrink(file));
              } catch (err) {
                setPreview(null);
                setProblem(err instanceof Error ? err.message : "That file could not be read.");
              }
            }}
          />
          <button
            type="submit"
            disabled={pending || !preview}
            className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-primary-dark disabled:opacity-60"
          >
            {pending ? "Saving…" : "Save logo"}
          </button>
        </form>

        {logoVersion && (
          <form action={removeLogoAction}>
            <button type="submit" className="rounded-md border border-line px-3 py-2 text-sm text-neutral-600 hover:bg-background hover:text-red-700">
              Remove logo
            </button>
          </form>
        )}
      </div>

      {(problem || state?.error) && <p className="text-sm text-red-700">{problem ?? state?.error}</p>}
      {state?.success && !problem && <p className="text-sm text-debit">Logo saved. It will print on every document.</p>}
    </div>
  );
}
