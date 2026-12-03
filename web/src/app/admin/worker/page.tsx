import AdminWorker from "@/components/admin/AdminWorker";

// Private page behind the admin gate: nothing to validate for instant navigation.
export const instant = false;

export default function Page() {
  return <AdminWorker />;
}
