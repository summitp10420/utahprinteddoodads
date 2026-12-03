"use client";
// Landing page for the emailed admin sign-in link: exchanges the one-time token for a session.
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/browser";

export default function AdminAuth() {
  const router = useRouter();
  const [msg, setMsg] = useState("Signing you in…");
  const done = useRef(false);

  useEffect(() => {
    if (done.current) return;
    done.current = true;
    const th = new URLSearchParams(window.location.search).get("th");
    if (!th) {
      setTimeout(() => setMsg("This sign-in link is incomplete. Request a new one."), 0);
      return;
    }
    supabase().auth.verifyOtp({ token_hash: th, type: "email" }).then(({ error }) => {
      if (error) setMsg("This sign-in link has expired or was already used. Request a new one on the admin page.");
      else router.replace("/admin");
    });
  }, [router]);

  return <p className="text-slate-600">{msg} <a className="text-blue-600 underline" href="/admin">Admin</a></p>;
}
