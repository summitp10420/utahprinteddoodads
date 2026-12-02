"use client";
// "Down for maintenance" when the desktop worker hasn't checked in (DECISIONS #2).
import { useWorkerOnline } from "@/components/useWorkerOnline";

export default function MaintenanceBanner() {
  const online = useWorkerOnline();
  if (online !== false) return null;
  return (
    <div role="alert" className="border-b border-amber-300 bg-amber-50">
      <div className="mx-auto max-w-5xl px-4 py-3 text-sm text-amber-900">
        <strong>Our print server is down for maintenance.</strong> Please come back later.
      </div>
    </div>
  );
}
