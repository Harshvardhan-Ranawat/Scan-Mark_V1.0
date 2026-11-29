import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/AppShell";

export function JoinSubject({ onDone }: { onDone: () => Promise<void> | void }) {
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const { data, error } = await supabase.rpc("join_subject_with_code", { _code: code });
    const r = data as { ok: boolean; message?: string; subject_name?: string } | null;
    if (error || !r?.ok) {
      setMsg({ tone: "error", text: error?.message ?? r?.message ?? "Could not join." });
      return;
    }
    setMsg({ tone: "success", text: `Enrolled in ${r.subject_name}.` });
    setCode("");
    await onDone();
  }
  return (
    <form onSubmit={submit} className="space-y-3 rounded-xl border bg-card p-5">
      <p className="text-sm">
        You are not enrolled in this subject. Enter the class code your teacher shows to enrol.
      </p>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <div className="flex gap-2">
        <Input
          required
          maxLength={20}
          placeholder="ABCD-EFGH"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          autoCapitalize="characters"
        />
        <Button>Join</Button>
      </div>
    </form>
  );
}
