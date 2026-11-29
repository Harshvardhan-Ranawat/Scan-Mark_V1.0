import { STATUS_STYLES } from "@/lib/student";

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium capitalize ${STATUS_STYLES[status] ?? "bg-muted"}`}>
      {status}
    </span>
  );
}
