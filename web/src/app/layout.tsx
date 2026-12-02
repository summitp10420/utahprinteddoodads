import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import MaintenanceBanner from "@/components/MaintenanceBanner";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
  title: "Utah Printed Doodads · instant 3D printing quotes",
  description: "Your file, your specs, your doodad. Upload a 3D model and get an instant quote from a real slice.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col bg-white text-slate-900">
        <header className="border-b border-slate-200">
          <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
            <Link href="/" className="font-semibold tracking-tight">
              Utah Printed Doodads
            </Link>
            <span className="hidden text-sm text-slate-500 sm:block">Your file, your specs, your doodad.</span>
          </div>
        </header>
        <MaintenanceBanner />
        <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8">{children}</main>
        <footer className="border-t border-slate-200 text-xs text-slate-500">
          <div className="mx-auto max-w-5xl px-4 py-4">
            McBrier Tools LLC · Salt Lake City, UT · Local pickup only · <strong>Test mode: no real orders</strong>
          </div>
        </footer>
      </body>
    </html>
  );
}
