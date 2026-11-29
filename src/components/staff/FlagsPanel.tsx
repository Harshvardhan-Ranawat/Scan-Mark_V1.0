import { useQuery } from "@tanstack/react-query";
import { Flag } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Card } from "@/components/AppShell";
import { unwrap } from "@/lib/auth";
import { useSettings } from "@/lib/settings";
import { formatInZone } from "@/lib/export";

/** Security flags visible to the caller (faculty: their students/sessions; dean: all). */
export function FlagsPanel() {
  const tz = useSettings().data?.institution_timezone ?? "Asia/Kolkata";
  const flags = useQuery({
    queryKey: ["flags"],
    queryFn: async () =>
      unwrap(
        await supabase
          .from("device_flags")
          .select(
            "id, kind, reason, created_at, students(enrollment_no, name), sessions(subjects(name, code))",
          )
          .order("created_at", { ascending: false })
          .limit(300),
      ),
  });
  return (
    <Card title="Security flags">
      <ul className="divide-y">
        {flags.data?.map((f) => {
          const st = f.students as { name: string; enrollment_no: string } | null;
          const sub = (f.sessions as { subjects: { name: string; code: string } | null } | null)
            ?.subjects;
          return (
            <li key={f.id} className="py-3">
              <div className="flex items-center gap-2 font-medium">
                <Flag className="h-4 w-4 text-destructive" />
                {st?.name}{" "}
                <span className="font-mono text-xs text-muted-foreground">{st?.enrollment_no}</span>
                <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-normal">
                  {f.kind.replace(/_/g, " ")}
                </span>
              </div>
              <p className="mt-1 text-sm">{f.reason}</p>
              <p className="text-xs text-muted-foreground">
                {sub ? `${sub.name} (${sub.code}) · ` : ""}
                {formatInZone(f.created_at, tz)}
              </p>
            </li>
          );
        })}
        {flags.data?.length === 0 && (
          <li className="py-4 text-sm text-muted-foreground">No flags.</li>
        )}
      </ul>
    </Card>
  );
}
