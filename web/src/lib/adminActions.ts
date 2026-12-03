// Order actions shared by the admin order page (buttons) and the action API (checks).
// Buttons on the order page: action -> allowed from-statuses -> target status.
export const ACTIONS = {
  approve: { from: ["in_review"], to: "approved", label: "Approve" },
  hold: { from: ["in_review"], to: "on_hold", label: "Put on hold", needsNote: true },
  release: { from: ["on_hold"], to: "in_review", label: "Back to review" },
  refuse: { from: ["in_review", "on_hold"], to: "refused", label: "Refuse + refund", needsNote: true },
  start_print: { from: ["approved"], to: "printing", label: "Start printing" },
  printed: { from: ["printing"], to: "printed", label: "Printed OK" },
  failed: { from: ["printing"], to: "failed_print", label: "Print failed", needsNote: true },
  reprint: { from: ["failed_print"], to: "approved", label: "Reprint (back to approved)" },
  ready: { from: ["printed"], to: "ready_for_pickup", label: "Ready for pickup (emails customer)" },
  complete: { from: ["ready_for_pickup"], to: "completed", label: "Picked up / completed" },
  refund: { from: ["refused"], to: "refunded", label: "Retry refund" },
} as const;
export type ActionName = keyof typeof ACTIONS;

export const FAILURE_CATEGORIES = ["printer", "material", "file", "operator"] as const;
