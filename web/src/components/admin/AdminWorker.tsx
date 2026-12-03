"use client";
import { useCallback, useEffect, useState } from "react";
import { adminApi, supabase } from "@/lib/browser";

/* eslint-disable @typescript-eslint/no-explicit-any -- rows straight from PostgREST */
export default function AdminWorker() {
  const [hb, setHb] = useState<any[]>([]);
  const [tasks, setTasks] = useState<any[]>([]);
  const [stuck, setStuck] = useState<any[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [now, setNow] = useState(0);

  const load = useCallback(async () => {
    const sb = supabase();
    const since = new Date(Date.now() - 7 * 86400_000).toISOString();
    const tenMin = new Date(Date.now() - 10 * 60_000).toISOString();
    const [h, t, s] = await Promise.all([
      sb.from("worker_heartbeats").select("*"),
      sb.from("worker_tasks").select("id, kind, status, attempts, max_attempts, last_error, created_at, upload_id, uploads(original_filename)")
        .gte("created_at", since).order("created_at", { ascending: false }).limit(200),
      sb.from("uploads").select("id, original_filename, status, updated_at").in("status", ["uploaded", "filtering", "slicing"]).lt("updated_at", tenMin),
    ]);
    setHb(h.data ?? []);
    setTasks(t.data ?? []);
    setStuck(s.data ?? []);
    setNow(Date.now());
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    const t = setInterval(load, 15_000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, [load]);

  async function retry(id: string) {
    try {
      await adminApi(`/api/admin/tasks/${id}/retry`);
      setMsg("Task queued again.");
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Retry failed");
    }
  }

  const counts = tasks.reduce((c: Record<string, number>, t) => ({ ...c, [t.status]: (c[t.status] ?? 0) + 1 }), {});
  const failed = tasks.filter((t) => t.status === "failed");

  return (
    <div className="space-y-6 text-sm">
      <section className="space-y-1">
        <h2 className="font-semibold">Desktop worker</h2>
        {hb.length === 0 ? <p className="text-red-700">No heartbeat ever received.</p> : hb.map((w) => {
          const age = Math.round((now - new Date(w.last_seen_at).getTime()) / 1000);
          return (
            <p key={w.worker_id}>
              <span className={`mr-2 inline-block h-2.5 w-2.5 rounded-full ${age < 60 ? "bg-green-500" : "bg-red-500"}`} />
              <strong>{w.worker_id}</strong> on {w.hostname} · v{w.version} · Bambu {w.slicer_version} · last seen {age}s ago
              {" "}· {w.status?.state}{w.status?.task_kind ? ` (${w.status.task_kind})` : ""} · {w.status?.processed ?? 0} done, {w.status?.failed ?? 0} failed since start
            </p>
          );
        })}
        <p className="text-xs text-slate-500">Offline for more than 60 s → the site shows &quot;down for maintenance&quot;. Fix: restart the worker on the desktop (manual §2).</p>
      </section>

      <section className="space-y-1">
        <h2 className="font-semibold">Last 7 days</h2>
        <p>{Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(" · ") || "No tasks."}</p>
      </section>

      <section className="space-y-2">
        <h2 className="font-semibold">Failed tasks</h2>
        {msg && <p className="text-blue-800">{msg}</p>}
        {failed.length === 0 ? <p className="text-slate-600">None.</p> : (
          <table className="w-full"><tbody>
            {failed.map((t) => (
              <tr key={t.id} className="border-t border-slate-100 align-top">
                <td className="py-1.5">{t.kind}<div className="text-xs text-slate-500">{new Date(t.created_at).toLocaleString()}</div></td>
                <td className="break-all">{t.uploads?.original_filename}</td>
                <td className="max-w-md break-words text-xs text-red-700">{t.last_error}</td>
                <td><button className="rounded bg-blue-600 px-2 py-1 text-xs text-white" onClick={() => retry(t.id)}>Retry</button></td>
              </tr>
            ))}
          </tbody></table>
        )}
      </section>

      <section className="space-y-1">
        <h2 className="font-semibold">Uploads stuck for 10+ minutes</h2>
        {stuck.length === 0 ? <p className="text-slate-600">None.</p> : (
          <ul>{stuck.map((u) => <li key={u.id}>{u.original_filename}: {u.status} since {new Date(u.updated_at).toLocaleString()}</li>)}</ul>
        )}
      </section>
    </div>
  );
}
