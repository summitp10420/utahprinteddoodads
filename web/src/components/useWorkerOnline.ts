"use client";
import { useEffect, useState } from "react";
import { workerOnline } from "@/lib/browser";

/** null = not known yet; re-checked every 30 s. */
export function useWorkerOnline(): boolean | null {
  const [online, setOnline] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    const check = () => workerOnline().then((v) => alive && setOnline(v));
    check();
    const t = setInterval(check, 30_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  return online;
}
