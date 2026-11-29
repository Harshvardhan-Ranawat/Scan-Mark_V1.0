/** Centralised attendance configuration shared by client and server. */
export const QR_PERIOD_SECONDS = 7;
export const CLAIM_MAX_WINDOWS = 17;
export const LOW_ATTENDANCE_THRESHOLD = 75;
export const DEFAULT_TIMEZONE = "Asia/Kolkata";

/**
 * Public origin used in QR links. Set VITE_PUBLIC_APP_ORIGIN to your deployed HTTPS origin;
 * otherwise the current origin is used (fine for localhost / LAN testing).
 */
export function publicAppOrigin(): string {
  const configured = (import.meta.env["VITE_PUBLIC_APP_ORIGIN"] as string | undefined)?.replace(
    /\/+$/,
    "",
  );
  if (configured) return configured;
  return typeof window !== "undefined" ? window.location.origin : "";
}

/** Programmes (must match public.programmes). One programme coordinator per programme. */
export const PROGRAMMES = [
  { code: "DFIS", name: "Msc DFIS" },
  { code: "CS", name: "Msc CS" },
  { code: "AIDS", name: "M.Tech AIDS" },
] as const;
export type ProgrammeCode = (typeof PROGRAMMES)[number]["code"];
/** Courses offered on the activation form = the programme names. */
export const COURSES = PROGRAMMES.map((p) => p.name);
/** Semesters offered on the activation form. */
export const SEMESTERS = ["1", "2", "3", "4"] as const;
/** The class centre must be a precise fix (mirrors private.max_centre_accuracy_m()). */
export const MAX_CENTRE_ACCURACY_M = 50;
