import Uploader from "@/components/Uploader";

export default function Home() {
  return (
    <div className="space-y-8">
      <section className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">Instant 3D printing quotes</h1>
        <p className="max-w-2xl text-slate-600">
          Upload a model and we slice it for real on our Bambu Lab X2D, so your price comes from the actual grams and
          print time, not a guess. Pick your settings, see the price change, and pick it up in Salt Lake City.
        </p>
      </section>
      <Uploader />
      <section className="grid gap-4 text-sm text-slate-600 sm:grid-cols-3">
        <div><strong className="block text-slate-900">1. Upload</strong>STL, 3MF or OBJ. We check it for printing problems.</div>
        <div><strong className="block text-slate-900">2. Choose specs</strong>Layer height, infill, walls, supports, quantity.</div>
        <div><strong className="block text-slate-900">3. Get your price</strong>From a real slice, usually in under a minute.</div>
      </section>
    </div>
  );
}
