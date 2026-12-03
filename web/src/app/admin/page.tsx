import AdminOrders from "@/components/admin/AdminOrders";

// Private page behind the admin gate: nothing to validate for instant navigation.
export const instant = false;

export default function Page() {
  return <AdminOrders />;
}
