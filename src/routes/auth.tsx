import { pickString } from "@/lib/search";
import { createFileRoute, redirect } from "@tanstack/react-router";

// Legacy alias: /auth -> /login (keeps the redirect parameter).
export const Route = createFileRoute("/auth")({
  head: () => ({
    meta: [
      { title: "Sign in — ScanMark" },
      { name: "description", content: "Sign in to ScanMark." },
    ],
  }),
  validateSearch: (s: Record<string, unknown>) => pickString(s, "redirect"),
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/login", search: search.redirect ? { redirect: search.redirect } : {} });
  },
});
