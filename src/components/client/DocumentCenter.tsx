"use client";

import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { AlertTriangle, Camera, Check, CheckCircle2, Clock, Eye, FileText, Loader2, RotateCcw, Trash2, Upload, X } from "lucide-react";
import { Badge, Banner, Button, PageTitle, ProgressBar, Select } from "@/components/ui";
import type { DocType, Stage } from "@/db/schema";
import { cn } from "@/lib/cn";

export type ChecklistItem = {
  id: string;
  type: DocType;
  label: string;
  hint: string;
  status: "PENDING" | "UPLOADED" | "VERIFIED" | "REJECTED";
  personIndex: number | null;
  rejectReason: string | null;
  issues: string[];
  readBack: string | null;
  files: { id: string; name: string; part: number }[];
};

type Person = { index: number; name: string };

const TYPE_OPTIONS: { value: DocType; label: string }[] = [
  { value: "PAN", label: "PAN card" },
  { value: "AADHAAR", label: "Aadhaar card" },
  { value: "PHOTO", label: "Passport-size photo" },
  { value: "SIGNATURE", label: "Specimen signature" },
  { value: "ADDRESS_PROOF", label: "Address proof" },
  { value: "OFFICE_PROOF", label: "Office address proof" },
];

const ISSUE_TEXT: Record<string, string> = {
  blurry: "looks blurry",
  cut_off: "edges are cut off",
  glare: "has glare",
  not_a_document: "doesn't look like a document",
  expired_or_old: "may be too old",
  multiple_documents: "has more than one document",
  unreadable: "is hard to read",
};

const ACCEPT = "image/jpeg,image/png,image/webp,application/pdf";
const ALLOWED = ACCEPT.split(",");
const MAX_BYTES = 10 * 1024 * 1024;
const COMPRESS_OVER = 1.5 * 1024 * 1024;

type RowStatus = "preparing" | "uploading" | "reading" | "ready" | "error";
type Row = {
  localId: string;
  file: File;
  status: RowStatus;
  progress: number;
  uploadId?: string;
  type: DocType | "";
  personIndex: number;
  source?: "ai" | "filename" | "none";
  issues: string[];
  error?: string;
};

export function DocumentCenter({ persons, items, canUpload, stage }: { persons: Person[]; items: ChecklistItem[]; canUpload: boolean; stage: Stage }) {
  const router = useRouter();
  const pickRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ tone: "success" | "danger"; text: string } | null>(null);

  const total = items.length;
  const done = items.filter((i) => i.status === "UPLOADED" || i.status === "VERIFIED").length;
  const pendingItems = items.filter((i) => i.status === "PENDING" || i.status === "REJECTED");
  const returned = items.filter((i) => i.status === "REJECTED");
  const multi = persons.length > 1;
  const personName = (i: number | null) => (i === null ? "Company" : (persons.find((p) => p.index === i)?.name ?? `Director ${i + 1}`));

  const groups = useMemo(() => {
    const g = new Map<string, ChecklistItem[]>();
    for (const it of items) {
      const k = it.personIndex === null ? "company" : String(it.personIndex);
      g.set(k, [...(g.get(k) ?? []), it]);
    }
    return [...g.entries()];
  }, [items]);

  const update = (id: string, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.localId === id ? { ...r, ...patch } : r)));

  /** Picks the first person who still needs this document type. */
  function defaultPerson(type: DocType | "" | null): number {
    if (!type || type === "OFFICE_PROOF") return 0;
    const need = items.find((i) => i.type === type && i.personIndex !== null && (i.status === "PENDING" || i.status === "REJECTED"));
    return need?.personIndex ?? 0;
  }

  async function onFiles(list: FileList | null) {
    if (!list || list.length === 0) return;
    const files = Array.from(list).slice(0, 20);
    const fresh: Row[] = files.map((file) => ({
      localId: crypto.randomUUID(),
      file,
      status: "preparing",
      progress: 0,
      type: "",
      personIndex: 0,
      issues: [],
    }));
    setRows((r) => [...r, ...fresh]);
    setSheetOpen(true);
    await runPool(fresh, 3, processRow);
  }

  async function processRow(row: Row) {
    try {
      let file = row.file;
      if (!ALLOWED.includes(file.type)) {
        throw new Error(/heic|heif/i.test(file.type || file.name) ? "iPhone HEIC photos aren't supported. Choose JPG, or set Camera → Formats → Most Compatible." : "Choose a JPG, PNG or PDF file.");
      }
      if (file.type.startsWith("image/") && file.size > COMPRESS_OVER) {
        const { default: compress } = await import("browser-image-compression");
        file = await compress(file, { maxSizeMB: 1.5, maxWidthOrHeight: 2200, useWebWorker: true, fileType: file.type });
      }
      if (file.size > MAX_BYTES) throw new Error(`This file is ${(file.size / 1048576).toFixed(1)} MB. The limit is 10 MB.`);

      update(row.localId, { status: "uploading", progress: 0 });
      const up = await api<{ uploadId: string; url: string; fields: Record<string, string> }>("/api/documents/upload-url", {
        fileName: row.file.name,
        mime: file.type,
        size: file.size,
      });
      await postToS3(up.url, up.fields, file, (p) => update(row.localId, { progress: p }));

      update(row.localId, { status: "reading", progress: 100, uploadId: up.uploadId });
      const a = await api<{ docType: DocType | null; source: "ai" | "filename" | "none"; issues: string[] }>("/api/documents/analyze", { uploadId: up.uploadId });
      update(row.localId, {
        status: "ready",
        type: a.docType ?? "",
        personIndex: defaultPerson(a.docType),
        source: a.source,
        issues: a.issues,
      });
    } catch (e) {
      update(row.localId, { status: "error", error: e instanceof Error ? e.message : "Upload failed. Please try again." });
    }
  }

  async function save() {
    const ready = rows.filter((r) => r.status === "ready");
    if (ready.some((r) => !r.type)) return setToast({ tone: "danger", text: "Choose what each file is before saving." });
    setSaving(true);
    try {
      const res = await api<{ pending: number; complete: boolean }>("/api/documents/attach", {
        files: ready.map((r) => ({ uploadId: r.uploadId!, type: r.type as DocType, personIndex: r.type === "OFFICE_PROOF" ? null : r.personIndex })),
      });
      const savedDocs = new Set(ready.map((r) => `${r.type}:${r.type === "OFFICE_PROOF" ? "c" : r.personIndex}`)).size;
      setRows((rs) => rs.filter((r) => r.status === "error"));
      setSheetOpen(rows.some((r) => r.status === "error"));
      setToast({ tone: "success", text: `${savedDocs} document${savedDocs === 1 ? "" : "s"} saved.` + (res.pending ? ` ${res.pending} still pending.` : "") });
      router.refresh();
      if (res.complete) router.push("/app");
    } catch (e) {
      setToast({ tone: "danger", text: e instanceof Error ? e.message : "Couldn't save. Please try again." });
    } finally {
      setSaving(false);
    }
  }

  const busy = rows.some((r) => r.status === "preparing" || r.status === "uploading" || r.status === "reading");
  const readyCount = rows.filter((r) => r.status === "ready").length;

  return (
    <>
      <PageTitle
        title={canUpload ? `${total} documents needed` : "Your documents"}
        subtitle={canUpload ? "Select them all together from your gallery or files. We work out which is which; you just confirm." : undefined}
      />

      <div className="flex flex-col gap-2 rounded-2xl border border-gray-200 bg-white p-4">
        <div className="flex items-center justify-between text-sm">
          <span className="font-semibold">{done} of {total} received</span>
          {pendingItems.length > 0 ? <Badge tone="warning">{pendingItems.length} pending</Badge> : <Badge tone="success">All received</Badge>}
        </div>
        <ProgressBar value={(done / total) * 100} tone={done === total ? "success" : "brand"} label="Documents received" />
      </div>

      {toast && (
        <Banner tone={toast.tone} role={toast.tone === "danger" ? "alert" : "status"} icon={toast.tone === "success" ? <Check size={18} className="text-success" /> : <AlertTriangle size={18} className="text-danger" />}>
          <div className="flex items-start justify-between gap-2">
            <span>{toast.text}</span>
            <button type="button" aria-label="Dismiss" onClick={() => setToast(null)} className="text-gray-500">
              <X size={16} />
            </button>
          </div>
        </Banner>
      )}

      {returned.length > 0 && (
        <Banner tone="danger" role="alert" icon={<AlertTriangle size={20} className="text-danger" />} title={`${returned.length} document${returned.length === 1 ? "" : "s"} returned by our team`}>
          The reason is shown on each one. Everything else is saved.
        </Banner>
      )}
      {canUpload && pendingItems.length > 0 && done > 0 && returned.length === 0 && (
        <Banner tone="warning" icon={<Clock size={20} className="text-warning" />} title={`${pendingItems.length} still pending`}>
          What you uploaded is saved. We&apos;ll remind you on WhatsApp, or add the rest now.
        </Banner>
      )}

      {groups.map(([key, list]) => (
        <section key={key} className="flex flex-col gap-2" aria-labelledby={`grp-${key}`}>
          {(multi || key === "company") && (
            <h2 id={`grp-${key}`} className="pt-2 text-sm font-semibold uppercase tracking-wide text-gray-500">
              {key === "company" ? "Company" : personName(Number(key))}
            </h2>
          )}
          {list.map((it) => (
            <ItemRow key={it.id} it={it} />
          ))}
        </section>
      ))}

      {canUpload && (
        <div className="fixed inset-x-0 bottom-0 z-10 border-t border-gray-200 bg-white p-4 sm:static sm:border-0 sm:bg-transparent sm:p-0">
          <div className="mx-auto flex max-w-3xl flex-col gap-2 sm:flex-row">
            <Button full onClick={() => pickRef.current?.click()}>
              <Upload size={20} aria-hidden /> Upload documents
            </Button>
            <Button full variant="secondary" onClick={() => camRef.current?.click()}>
              <Camera size={20} aria-hidden /> Take a photo
            </Button>
          </div>
          <input ref={pickRef} type="file" accept={ACCEPT} multiple hidden onChange={(e) => { void onFiles(e.target.files); e.target.value = ""; }} />
          <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { void onFiles(e.target.files); e.target.value = ""; }} />
        </div>
      )}
      {!canUpload && stage !== "ONBOARDING" && (
        <p className="text-sm text-gray-600">Your documents are with our team. To change one, contact your advisor.</p>
      )}

      {sheetOpen && rows.length > 0 && (
        <div className="fixed inset-0 z-30 flex items-end justify-center bg-gray-900/50 sm:items-center" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
          <div className="flex max-h-[92dvh] w-full max-w-lg flex-col gap-4 overflow-y-auto rounded-t-2xl bg-white p-5 sm:rounded-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="sheet-title" className="text-xl font-bold">{rows.length} file{rows.length === 1 ? "" : "s"} selected</h2>
                <p className="text-sm text-gray-600">{busy ? "Uploading and reading your files…" : "Check each label. Change it if we got it wrong."}</p>
              </div>
              <button type="button" aria-label="Close" disabled={busy || saving} onClick={() => setSheetOpen(false)} className="rounded-lg p-1 text-gray-500 hover:bg-gray-100 disabled:opacity-40">
                <X size={22} />
              </button>
            </div>

            <ul className="flex flex-col gap-3" aria-live="polite">
              {rows.map((r) => (
                <li key={r.localId} className={cn("flex flex-col gap-2 rounded-xl border p-3", r.status === "error" ? "border-red-200 bg-danger-soft" : "border-gray-200")}>
                  <div className="flex items-center gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-gray-100">
                      {r.status === "ready" ? <CheckCircle2 size={20} className="text-success" /> : r.status === "error" ? <AlertTriangle size={20} className="text-danger" /> : <Loader2 size={20} className="animate-spin text-brand" />}
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-sm font-semibold">{r.file.name}</span>
                      <span className={cn("text-xs", r.status === "error" ? "text-danger" : "text-gray-600")}>
                        {r.status === "preparing" && "Preparing…"}
                        {r.status === "uploading" && `Uploading ${r.progress}%`}
                        {r.status === "reading" && "Reading the document…"}
                        {r.status === "ready" && (r.source === "ai" && r.type ? "Detected automatically" : "Choose what this is")}
                        {r.status === "error" && r.error}
                      </span>
                    </div>
                    {r.status === "error" ? (
                      <div className="flex gap-1">
                        <button type="button" aria-label={`Retry ${r.file.name}`} onClick={() => { update(r.localId, { status: "preparing", error: undefined }); void processRow(r); }} className="rounded-lg p-2 text-brand hover:bg-white">
                          <RotateCcw size={18} />
                        </button>
                        <button type="button" aria-label={`Remove ${r.file.name}`} onClick={() => setRows((rs) => rs.filter((x) => x.localId !== r.localId))} className="rounded-lg p-2 text-gray-600 hover:bg-white">
                          <Trash2 size={18} />
                        </button>
                      </div>
                    ) : (
                      r.status === "ready" && (
                        <button type="button" aria-label={`Remove ${r.file.name}`} onClick={() => setRows((rs) => rs.filter((x) => x.localId !== r.localId))} className="rounded-lg p-2 text-gray-500 hover:bg-gray-100">
                          <Trash2 size={18} />
                        </button>
                      )
                    )}
                  </div>
                  {r.status === "uploading" && <ProgressBar value={r.progress} label={`Uploading ${r.file.name}`} />}
                  {r.status === "ready" && (
                    <div className={cn("grid gap-2", multi && r.type !== "OFFICE_PROOF" ? "grid-cols-2" : "grid-cols-1")}>
                      <Select aria-label={`What is ${r.file.name}?`} value={r.type} onChange={(e) => update(r.localId, { type: e.target.value as DocType, personIndex: defaultPerson(e.target.value as DocType) })} className={cn(!r.type && "border-amber-500 bg-warning-soft")}>
                        <option value="">Choose document…</option>
                        {TYPE_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>{o.label}</option>
                        ))}
                      </Select>
                      {multi && r.type !== "OFFICE_PROOF" && (
                        <Select aria-label={`Whose document is ${r.file.name}?`} value={r.personIndex} onChange={(e) => update(r.localId, { personIndex: Number(e.target.value) })}>
                          {persons.map((p) => (
                            <option key={p.index} value={p.index}>{p.name}</option>
                          ))}
                        </Select>
                      )}
                    </div>
                  )}
                  {r.status === "ready" && r.issues.length > 0 && (
                    <p className="text-xs text-warning">This file {r.issues.map((i) => ISSUE_TEXT[i] ?? i).join(", ")}. You can still save it, or choose a clearer one.</p>
                  )}
                </li>
              ))}
            </ul>

            <MissingHint items={pendingItems} rows={rows} personName={personName} multi={multi} />

            <div className="flex flex-col gap-2">
              <Button full onClick={save} disabled={busy || saving || readyCount === 0}>
                {saving ? "Saving…" : busy ? "Please wait…" : `Save ${readyCount} file${readyCount === 1 ? "" : "s"}`}
              </Button>
              <Button variant="ghost" full disabled={busy || saving} onClick={() => pickRef.current?.click()}>
                Add more files
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function ItemRow({ it }: { it: ChecklistItem }) {
  const tone = it.status === "VERIFIED" ? "success" : it.status === "UPLOADED" ? "success" : it.status === "REJECTED" ? "danger" : "neutral";
  const text = it.status === "VERIFIED" ? "Verified" : it.status === "UPLOADED" ? "Received" : it.status === "REJECTED" ? "Fix needed" : "Needed";
  return (
    <div className={cn("flex flex-col gap-2 rounded-xl border bg-white p-3.5", it.status === "REJECTED" ? "border-red-200" : "border-gray-200")}>
      <div className="flex items-center gap-3">
        <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg", it.status === "UPLOADED" || it.status === "VERIFIED" ? "bg-success-soft" : it.status === "REJECTED" ? "bg-danger-soft" : "bg-brand-soft")}>
          {it.status === "UPLOADED" || it.status === "VERIFIED" ? <Check size={18} className="text-success" /> : it.status === "REJECTED" ? <AlertTriangle size={18} className="text-danger" /> : <FileText size={18} className="text-brand" />}
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-semibold">{it.label}</span>
          <span className={cn("text-xs", it.status === "REJECTED" ? "text-danger" : "text-gray-600")}>
            {it.status === "REJECTED" ? `Returned: ${it.rejectReason}` : it.readBack ?? (it.status === "PENDING" ? it.hint : `${it.files.length} file${it.files.length === 1 ? "" : "s"}`)}
          </span>
        </div>
        <Badge tone={tone}>{text}</Badge>
      </div>
      {it.files.length > 0 && (
        <div className="flex flex-wrap gap-2 pl-12">
          {it.files.map((f) => (
            <a key={f.id} href={`/api/files/${f.id}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-brand">
              <Eye size={14} aria-hidden /> View{it.files.length > 1 ? ` part ${f.part}` : ""}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function MissingHint({ items, rows, personName, multi }: { items: ChecklistItem[]; rows: Row[]; personName: (i: number | null) => string; multi: boolean }) {
  const covered = new Set(rows.filter((r) => r.status === "ready" && r.type).map((r) => (r.type === "OFFICE_PROOF" ? "OFFICE_PROOF:c" : `${r.type}:${r.personIndex}`)));
  const missing = items.filter((i) => !covered.has(i.type === "OFFICE_PROOF" ? "OFFICE_PROOF:c" : `${i.type}:${i.personIndex}`));
  if (missing.length === 0) return <Banner tone="success">This covers everything still needed.</Banner>;
  return (
    <div className="flex gap-2 rounded-xl bg-gray-50 p-3 text-sm">
      <Clock size={18} className="mt-0.5 shrink-0 text-gray-500" aria-hidden />
      <p>
        <strong>Still missing after this:</strong> {missing.map((m) => m.label + (multi && m.personIndex !== null ? ` (${personName(m.personIndex)})` : "")).join(", ")}. You can add them later — what you upload now is saved.
      </p>
    </div>
  );
}

async function api<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

function postToS3(url: string, fields: Record<string, string>, file: Blob, onProgress: (p: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    form.append("file", file);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error("Upload was refused. Please try again.")));
    xhr.onerror = () => reject(new Error("Upload stopped: check your internet and tap retry."));
    xhr.send(form);
  });
}

async function runPool<T>(items: T[], size: number, fn: (t: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(size, queue.length) }, async () => {
      while (queue.length) await fn(queue.shift()!);
    }),
  );
}
