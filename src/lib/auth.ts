import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";

export type AppRole = "student" | "faculty" | "coordinator" | "dean";

export type Me = {
  userId: string;
  email: string | null;
  roles: AppRole[];
  displayName: string;
  designation: string;
  student: {
    id: string;
    name: string;
    enrollment_no: string;
    course: string | null;
    semester: string | null;
  } | null;
  requestedRole: string | null;
  requestedProgramme: string | null;
  programme: { code: string; name: string } | null;
};

const LABELS: Record<AppRole, string> = {
  coordinator: "Programme Coordinator",
  dean: "Dean",
  faculty: "Faculty",
  student: "Student",
};
const ORDER: AppRole[] = ["dean", "coordinator", "faculty", "student"];

export function designationOf(roles: AppRole[]) {
  return (
    ORDER.filter((r) => roles.includes(r))
      .map((r) => LABELS[r])
      .join(" · ") || "No role yet"
  );
}

export function homeFor(roles: AppRole[]): string {
  if (roles.includes("dean")) return "/dean";
  if (roles.includes("faculty")) return "/dashboard";
  if (roles.includes("student")) return "/student";
  return "/onboarding";
}

async function loadMe(): Promise<Me | null> {
  const { data } = await supabase.auth.getUser();
  const u = data.user;
  if (!u) return null;
  const [{ data: roleRows }, { data: st }, { data: assignment }] = await Promise.all([
    supabase.from("user_roles").select("role").eq("user_id", u.id),
    supabase
      .from("students")
      .select("id, name, enrollment_no, course, semester")
      .eq("user_id", u.id)
      .maybeSingle(),
    supabase
      .from("coordinator_assignments")
      .select("programmes(code, name)")
      .eq("user_id", u.id)
      .maybeSingle(),
  ]);
  const roles = (roleRows ?? []).map((r) => r.role as AppRole);
  const meta = (u.user_metadata ?? {}) as {
    full_name?: string;
    requested_role?: string;
    requested_programme?: string;
  };
  const programme =
    (assignment?.programmes as { code: string; name: string } | null | undefined) ?? null;
  return {
    userId: u.id,
    email: u.email ?? null,
    roles,
    // Staff names come from Auth metadata (display only); students from their record.
    displayName: st?.name ?? (meta.full_name?.trim() || u.email || "Signed in"),
    designation: programme
      ? designationOf(roles).replace(
          "Programme Coordinator",
          `Programme Coordinator (${programme.name})`,
        )
      : designationOf(roles),
    student: st ?? null,
    requestedRole: meta.requested_role ?? null,
    requestedProgramme: meta.requested_programme ?? null,
    programme,
  };
}

export function useMe() {
  const qc = useQueryClient();
  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_IN" || event === "SIGNED_OUT" || event === "USER_UPDATED")
        qc.invalidateQueries({ queryKey: ["me"] });
    });
    return () => data.subscription.unsubscribe();
  }, [qc]);
  return useQuery({ queryKey: ["me"], queryFn: loadMe, staleTime: 30_000 });
}

export async function signOut() {
  await supabase.auth.signOut();
  window.location.assign("/login");
}

/** Throws a readable Error for Supabase errors. */
export function unwrap<T>(res: { data: T; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data;
}
