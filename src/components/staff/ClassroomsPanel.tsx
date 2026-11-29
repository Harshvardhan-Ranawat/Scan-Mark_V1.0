import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ExternalLink, LocateFixed, MapPin, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Card, Notice } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useClassrooms, type Classroom } from "@/lib/classrooms";
import { MAX_CENTRE_ACCURACY_M } from "@/lib/config";
import { getBrowserLocation, parseCoordinates } from "@/lib/geo";
import { archiveClassroomFn, saveClassroomFn } from "@/lib/staff.functions";

/**
 * Classroom locations used as GPS centres, so faculty can start sessions from a laptop.
 * Managed by programme coordinators and the dean.
 */
export function ClassroomsPanel() {
  const qc = useQueryClient();
  const rooms = useClassrooms();
  const [name, setName] = useState("");
  const [coords, setCoords] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  async function saveWith(
    source: "device" | "manual",
    lat: number,
    lng: number,
    accuracy: number | null,
    id: string | null = null,
    roomName = name,
  ) {
    const r = await saveClassroomFn({ data: { id, name: roomName, lat, lng, accuracy, source } });
    if (!r.ok) {
      setMsg({ tone: "error", text: r.message });
      return false;
    }
    qc.invalidateQueries({ queryKey: ["classrooms"] });
    return true;
  }

  async function captureHere(id: string | null = null, roomName = name) {
    if (!roomName.trim()) {
      setMsg({ tone: "error", text: "Enter the classroom name first." });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const loc = await getBrowserLocation();
      if (!loc.ok) {
        setMsg({ tone: "error", text: loc.message });
        return;
      }
      if (loc.accuracy === null || loc.accuracy > MAX_CENTRE_ACCURACY_M) {
        setMsg({
          tone: "error",
          text: `This device's location is too imprecise (${loc.accuracy === null ? "unknown" : `±${Math.round(loc.accuracy)} m`}). Stand inside the room with your phone (GPS on), or paste coordinates from Google Maps instead.`,
        });
        return;
      }
      if (await saveWith("device", loc.lat, loc.lng, loc.accuracy, id, roomName)) {
        setMsg({
          tone: "success",
          text: `${roomName.trim()} saved from this device (accuracy ±${Math.round(loc.accuracy)} m).`,
        });
        if (!id) setName("");
      }
    } finally {
      setBusy(false);
    }
  }

  async function saveManual(e: React.FormEvent) {
    e.preventDefault();
    const c = parseCoordinates(coords);
    if (!name.trim()) {
      setMsg({ tone: "error", text: "Enter the classroom name." });
      return;
    }
    if (!c) {
      setMsg({
        tone: "error",
        text: `Paste coordinates like 15.413667, 74.011833 or 15°24'49.2"N 74°00'42.6"E (from Google Maps: right-click the room → click the numbers).`,
      });
      return;
    }
    setBusy(true);
    setMsg(null);
    if (await saveWith("manual", c.lat, c.lng, null)) {
      setMsg({ tone: "success", text: `${name.trim()} saved.` });
      setName("");
      setCoords("");
    }
    setBusy(false);
  }

  async function remove(room: Classroom) {
    if (!window.confirm(`Remove ${room.name}? Past sessions keep their records.`)) return;
    const r = await archiveClassroomFn({ data: { id: room.id } });
    if (!r.ok) {
      toast.error(r.message);
      return;
    }
    qc.invalidateQueries({ queryKey: ["classrooms"] });
  }

  return (
    <div className="space-y-6">
      <Card
        title={
          <span className="inline-flex items-center gap-2">
            <MapPin className="h-5 w-5" />
            Add a classroom
          </span>
        }
      >
        <p className="mb-4 text-sm text-muted-foreground">
          Faculty pick a saved classroom when starting a session, so attendance location works even
          when they teach from a laptop. Save each room once: either stand inside it with your phone
          and tap <b>Use this device</b>, or paste its coordinates from Google Maps.
        </p>
        <form
          onSubmit={saveManual}
          className="grid gap-3 sm:grid-cols-[1.2fr_1.2fr_auto_auto] sm:items-end"
        >
          <div className="space-y-1">
            <Label htmlFor="room-name">Classroom name</Label>
            <Input
              id="room-name"
              maxLength={80}
              placeholder="e.g. Lab 3, Block B"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="room-coords">Coordinates (optional)</Label>
            <Input
              id="room-coords"
              placeholder={`15.413667, 74.011833 or 15°24'49.2"N 74°00'42.6"E`}
              value={coords}
              onChange={(e) => setCoords(e.target.value)}
            />
          </div>
          <Button type="button" variant="outline" disabled={busy} onClick={() => captureHere()}>
            <LocateFixed className="mr-1 h-4 w-4" />
            Use this device
          </Button>
          <Button disabled={busy || !coords.trim()}>Save coordinates</Button>
        </form>
        {msg && (
          <div className="mt-3">
            <Notice tone={msg.tone}>{msg.text}</Notice>
          </div>
        )}
      </Card>

      <Card title="Saved classrooms">
        <ul className="divide-y">
          {rooms.data?.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div>
                <div className="font-medium">{r.name}</div>
                <div className="text-xs text-muted-foreground">
                  {r.lat.toFixed(5)}, {r.lng.toFixed(5)} ·{" "}
                  {r.source === "device"
                    ? `captured on a device (±${Math.round(Number(r.accuracy_m ?? 0))} m)`
                    : "entered from a map"}
                </div>
              </div>
              <div className="flex gap-1">
                <Button asChild size="sm" variant="ghost" title="Open in Google Maps">
                  <a
                    href={`https://www.google.com/maps?q=${r.lat},${r.lng}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <ExternalLink className="h-4 w-4" />
                  </a>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  title="Re-capture from this device"
                  disabled={busy}
                  onClick={() => captureHere(r.id, r.name)}
                >
                  <LocateFixed className="h-4 w-4" />
                </Button>
                <Button size="sm" variant="ghost" title="Remove" onClick={() => remove(r)}>
                  <Trash2 className="h-4 w-4 text-destructive" />
                </Button>
              </div>
            </li>
          ))}
          {rooms.data?.length === 0 && (
            <li className="py-4 text-sm text-muted-foreground">No classrooms saved yet.</li>
          )}
        </ul>
      </Card>
    </div>
  );
}
