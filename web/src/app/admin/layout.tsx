import type { Metadata } from "next";
import { Suspense } from "react";
import AdminShell from "@/components/admin/AdminShell";

export const metadata: Metadata = {
  title: "Admin · Utah Printed Doodads",
  robots: { index: false, follow: false },
};

// Private, signed-in pages: no instant-navigation shell to validate (the gate shows "Loading…" until it knows who you are).
export const instant = false;

export default function AdminLayout({ children }: LayoutProps<"/admin">) {
  return (
    <Suspense fallback={<p className="text-slate-500">Loading…</p>}>
      <AdminShell>{children}</AdminShell>
    </Suspense>
  );
}
