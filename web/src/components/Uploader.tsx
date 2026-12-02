"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import ModelViewer, { type Dims } from "@/components/ModelViewer";
import { useWorkerOnline } from "@/components/useWorkerOnline";
import { api, publicConfig, supabase } from "@/lib/browser";

type Stage = "idle" | "starting" | "uploading" | "finishing";

export default function Uploader() {
  const router = useRouter();
  const online = useWorkerOnline();
  const [cfg, setCfg] = useState<{ types: string[]; maxMb: number }>({ types: ["stl", "3mf", "obj"], maxMb: 100 });
  const [file, setFile] = useState<File | null>(null);
  const [data, setData] = useState<ArrayBuffer | null>(null);
  const [dims, setDims] = useState<Dims | null>(null);
  const [stage, setStage] = useState<Stage>("idle");
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);

  useEffect(() => {
    publicConfig().then((c) =>
      setCfg({
        types: (c["filter.allowed_types"] as string[]) ?? ["stl", "3mf", "obj"],
        maxMb: Number(c["filter.max_file_mb"] ?? 100),
      }),
    );
  }, []);

  const ext = file?.name.split(".").pop()?.toLowerCase() ?? "";

  const choose = useCallback(
    (f: File | undefined) => {
      setError(null);
      setDims(null);
      setData(null);
      if (!f) return setFile(null);
      const e = f.name.split(".").pop()?.toLowerCase() ?? "";
      if (!cfg.types.includes(e)) return setError(`We accept ${cfg.types.map((t) => t.toUpperCase()).join(", ")} files.`);
      if (f.size > cfg.maxMb * 1024 * 1024) return setError(`Files can be up to ${cfg.maxMb} MB.`);
      setFile(f);
      f.arrayBuffer().then(setData);
    },
    [cfg],
  );

  async function upload() {
    if (!file) return;
    setError(null);
    try {
      setStage("starting");
      const { upload_id, path, token } = await api<{ upload_id: string; path: string; token: string }>("/api/uploads", {
        filename: file.name, size_bytes: file.size,
      });
      setStage("uploading");
      const { error: upErr } = await supabase().storage.from("uploads").uploadToSignedUrl(path, token, file, {
        contentType: "application/octet-stream",
      });
      if (upErr) {
        throw new Error(/size|large|payload/i.test(upErr.message)
          ? "That file is too large for our storage right now (limit 50 MB). Please try a smaller file."
          : `Upload failed: ${upErr.message}`);
      }
      setStage("finishing");
      await api(`/api/uploads/${upload_id}/complete`);
      router.push(`/upload/${upload_id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
      setStage("idle");
    }
  }

  const busy = stage !== "idle";
  const tiny = dims && Math.max(...dims) < 10;
  const huge = dims && Math.max(...dims) > 1000;

  return (
    <div className="space-y-4">
      <label
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); choose(e.dataTransfer.files[0]); }}
        className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-10 text-center transition ${
          drag ? "border-blue-500 bg-blue-50" : "border-slate-300 hover:border-slate-400"}`}
      >
        <input type="file" className="sr-only" accept={cfg.types.map((t) => `.${t}`).join(",")}
               onChange={(e) => choose(e.target.files?.[0])} disabled={busy} data-testid="file-input" />
        <span className="text-base font-medium">{file ? file.name : "Drop your 3D model here, or click to choose"}</span>
        <span className="mt-1 text-sm text-slate-500">
          {cfg.types.map((t) => t.toUpperCase()).join(", ")} · up to {cfg.maxMb} MB · one model per order
        </span>
      </label>

      {file && (
        <div className="space-y-2">
          <ModelViewer data={data} fileType={ext} onDims={setDims} />
          {dims && (
            <p className="text-sm text-slate-600">
              Size as uploaded: <strong>{dims.map((d) => d.toFixed(1)).join(" × ")} mm</strong>
              {tiny && " (very small: if it was designed in inches, we'll offer to scale it)"}
              {huge && " (very large: if it was exported in micrometres, we'll offer to scale it)"}
            </p>
          )}
        </div>
      )}

      {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}

      <button
        onClick={upload}
        disabled={!file || busy || online === false}
        className="w-full rounded-lg bg-blue-600 px-4 py-3 font-medium text-white disabled:cursor-not-allowed disabled:bg-slate-300 sm:w-auto"
      >
        {stage === "starting" ? "Starting…" : stage === "uploading" ? "Uploading…" : stage === "finishing" ? "Almost done…"
          : online === false ? "Uploads paused (maintenance)" : "Upload and get a quote"}
      </button>
    </div>
  );
}
