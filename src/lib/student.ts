export function studentEmail(enrollment: string) {
  const slug = enrollment.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `${slug}@student.scanmark.app`;
}

export const STATUS_STYLES: Record<string, string> = {
  open: "bg-primary/15 text-primary",
  finalized: "bg-muted text-foreground",
  approved: "bg-accent text-accent-foreground",
  ratified: "bg-secondary text-secondary-foreground",
};
