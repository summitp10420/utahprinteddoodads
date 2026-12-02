// POST /api/uploads {filename, size_bytes} -> creates the uploads row and a signed upload URL.
// The browser then uploads the file straight to Supabase Storage (DECISIONS #9).
import { adminClient, configRows, HttpError, jsonError, readJson, requireCaller, workerOnline } from "@/lib/server";

const MAX_UPLOADS_PER_HOUR = 30;

export async function POST(req: Request) {
  try {
    const caller = await requireCaller(req);
    const body = await readJson(req);
    const filename = String(body.filename ?? "").slice(0, 255);
    const size = Number(body.size_bytes);
    const { values: cfg } = await configRows();
    const allowed = (cfg["filter.allowed_types"] as string[] | undefined) ?? ["stl", "3mf", "obj"];
    const maxMb = Number(cfg["filter.max_file_mb"] ?? 100);
    const ext = filename.includes(".") ? filename.split(".").pop()!.toLowerCase() : "";

    if (!(await workerOnline())) {
      throw new HttpError(503, "Our print server is down for maintenance. Please come back later.");
    }
    if (!allowed.includes(ext)) {
      throw new HttpError(400, `We accept ${allowed.map((t) => t.toUpperCase()).join(", ")} files.`);
    }
    if (!(size > 0)) throw new HttpError(400, "The file is empty.");
    if (size > maxMb * 1024 * 1024) throw new HttpError(400, `Files can be up to ${maxMb} MB.`);

    const db = adminClient();
    const since = new Date(Date.now() - 3600_000).toISOString();
    const { count } = await db.from("uploads").select("id", { count: "exact", head: true })
      .eq("customer_id", caller.customerId).gte("created_at", since);
    if ((count ?? 0) >= MAX_UPLOADS_PER_HOUR) {
      throw new HttpError(429, "Too many uploads in the last hour. Please try again later.");
    }

    const id = crypto.randomUUID();
    const path = `${caller.customerId}/${id}/original.${ext}`;
    const { data: signed, error: signErr } = await db.storage.from("uploads").createSignedUploadUrl(path);
    if (signErr || !signed) throw signErr ?? new Error("no signed upload URL");
    const { error } = await db.from("uploads").insert({
      id, customer_id: caller.customerId, storage_path: path, original_filename: filename,
      file_type: ext, size_bytes: size, status: "uploaded",
    });
    if (error) throw error;
    return Response.json({ upload_id: id, path, token: signed.token });
  } catch (e) {
    return jsonError(e);
  }
}
