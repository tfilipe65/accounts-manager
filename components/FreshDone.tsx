"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { restoreBackupAction } from "@/lib/actions/backup-actions";

/**
 * Shown after "Start fresh": the backup that was made first is handed over as a file to save on the computer (it starts
 * downloading by itself), and one button puts everything back if it was a mistake.
 */
export default function FreshDone({ file }: { file: string }) {
  const router = useRouter();
  const url = `/settings/backup/download?file=${encodeURIComponent(file)}`;
  const [pending, start] = useTransition();
  const [result, setResult] = useState<{ error?: string; message?: string } | null>(null);

  useEffect(() => {
    const a = document.createElement("a");
    a.href = url;
    a.download = file;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }, [url, file]);

  return (
    <div className="flex flex-col gap-2 rounded-md border border-green-300 bg-green-50 p-3 text-sm">
      <p className="font-semibold text-green-800">All entries and master data are cleared.</p>
      <p className="text-neutral-700">
        Before clearing, a backup was made. <strong>Save it somewhere safe</strong> (a USB stick or OneDrive): with it, everything can be put back later, even from another PC.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <a href={url} download={file} className="rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:bg-primary-dark">
          Save the backup file to my computer
        </a>
        <button
          type="button"
          disabled={pending || !!result?.message}
          onClick={() => {
            if (!window.confirm("Put everything back as it was before Start fresh? What is in the company now is backed up first.")) return;
            start(async () => {
              const r = await restoreBackupAction(file, undefined, new FormData());
              setResult(r);
              if (r.success) router.refresh();
            });
          }}
          className="rounded-md border border-primary px-3 py-1.5 text-xs font-semibold text-primary hover:bg-background disabled:opacity-60"
        >
          {pending ? "Restoring…" : "Undo: restore the data"}
        </button>
      </div>
      <p className="break-all text-xs text-neutral-500">{file}</p>
      {result?.error && <p className="text-xs text-red-700">{result.error}</p>}
      {result?.message && <p className="text-xs text-green-800">{result.message}</p>}
    </div>
  );
}
