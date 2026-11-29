import React, { useState } from 'react';
import { Copy, Check, FileText, X } from 'lucide-react';

/**
 * The pay panel's small parts, shared with the top-up dialog. [1.175.0] Moved out of
 * PayBookingPanel unchanged, so the second transfer is copied and previewed exactly as the first.
 */

/** `display` is what is shown when it differs from what is copied: "₱4,000.00" on screen, "4000" into a banking app. */
export function CopyField({ label, value, display }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard is unavailable over plain http and in some embedded browsers. The number is
      // still on screen and selectable, so this fails quietly rather than claiming success.
    }
  };
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg bg-surface px-2.5 py-1.5 ring-1 ring-inset ring-line">
      <span className="min-w-0">
        <span className="block text-micro font-semibold uppercase tracking-[0.1em] text-slate-400">{label}</span>
        <span className="block truncate font-mono text-note font-bold tabular-nums text-slate-900">{display ?? value}</span>
      </span>
      <button
        type="button"
        onClick={copy}
        aria-label={`Copy ${label}`}
        className="flex h-7 w-7 flex-shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-slate-100 text-slate-600 transition-colors hover:bg-slate-200"
      >
        {copied ? <Check className="h-3.5 w-3.5 text-brand-600" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
    </div>
  );
}

/**
 * What the patient is about to send, shown back to them.
 *
 * The single cheapest way to stop an unreadable screenshot reaching a cashier: at thumbnail size
 * it is obvious whether the figures are legible, and correcting it here costs one click instead of
 * a rejection, a phone call and a second upload.
 */
export function ProofPreview({ file, onClear }) {
  const [src, setSrc] = useState('');

  React.useEffect(() => {
    if (!file || file.type === 'application/pdf') { setSrc(''); return undefined; }
    const url = URL.createObjectURL(file);
    setSrc(url);
    // Revoked on replacement as well as unmount: picking three files in a row would otherwise
    // leak two blobs for the life of the page.
    return () => URL.revokeObjectURL(url);
  }, [file]);

  if (!file) return null;

  return (
    <div className="mt-2 flex items-center gap-2.5 rounded-lg border border-line bg-surface p-2">
      {src ? (
        <img src={src} alt="" className="h-16 w-16 flex-shrink-0 rounded-md border border-line object-cover" />
      ) : (
        <span className="flex h-16 w-16 flex-shrink-0 items-center justify-center rounded-md border border-line bg-slate-50 text-slate-400">
          <FileText className="h-6 w-6" aria-hidden="true" />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-fine font-semibold text-slate-800">{file.name}</span>
        <span className="block text-fine text-slate-500">
          {(file.size / 1024).toFixed(0)} KB — check the reference and amount are readable
        </span>
      </span>
      <button
        type="button"
        onClick={onClear}
        aria-label="Remove this file"
        className="flex h-7 w-7 flex-shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-slate-100 text-slate-500 transition-colors hover:bg-slate-200 hover:text-slate-700"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

