import { Suspense } from "react";
import UploadView from "@/components/UploadView";

export default function UploadPage({ params }: PageProps<"/upload/[id]">) {
  return (
    <Suspense fallback={<p className="text-slate-500">Loading…</p>}>
      <UploadPageInner params={params} />
    </Suspense>
  );
}

async function UploadPageInner({ params }: { params: PageProps<"/upload/[id]">["params"] }) {
  const { id } = await params;
  return <UploadView id={id} />;
}
