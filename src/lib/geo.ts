export type LocationResult =
  | { ok: true; lat: number; lng: number; accuracy: number | null }
  | {
      ok: false;
      reason: "insecure" | "unsupported" | "denied" | "unavailable" | "timeout";
      message: string;
    };

const MESSAGES = {
  insecure: "Location needs a secure (HTTPS) connection. Open the attendance link over https://.",
  unsupported:
    "This browser cannot share location. Use a current version of Chrome, Safari or Firefox.",
  denied:
    "Location permission was denied. Allow location for this site in your browser settings, then try again.",
  unavailable: "Your location is unavailable right now. Turn on device location/GPS and try again.",
  timeout:
    "Getting your location took too long. Move near a window or turn on precise location and try again.",
} as const;

/** Browser-only: asks for the current position. Never invents coordinates. */
export function getBrowserLocation(timeoutMs = 15000): Promise<LocationResult> {
  if (typeof window === "undefined")
    return Promise.resolve({ ok: false, reason: "unsupported", message: MESSAGES.unsupported });
  if (!window.isSecureContext)
    return Promise.resolve({ ok: false, reason: "insecure", message: MESSAGES.insecure });
  if (!("geolocation" in navigator))
    return Promise.resolve({ ok: false, reason: "unsupported", message: MESSAGES.unsupported });
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (p) => {
        const { latitude, longitude, accuracy } = p.coords;
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
          resolve({ ok: false, reason: "unavailable", message: MESSAGES.unavailable });
          return;
        }
        resolve({
          ok: true,
          lat: latitude,
          lng: longitude,
          accuracy: Number.isFinite(accuracy) ? accuracy : null,
        });
      },
      (err) => {
        const reason =
          err.code === err.PERMISSION_DENIED
            ? "denied"
            : err.code === err.TIMEOUT
              ? "timeout"
              : "unavailable";
        resolve({ ok: false, reason, message: MESSAGES[reason] });
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 },
    );
  });
}

/**
 * Parses coordinates as copied from Google Maps, either decimal ("15.413667, 74.011833") or
 * degrees-minutes-seconds ("15°24'49.2"N 74°00'42.6"E"). Returns null if not understood.
 */
export function parseCoordinates(text: string): { lat: number; lng: number } | null {
  const t = text.trim().replace(/[′’]/g, "'").replace(/[″”]/g, '"');
  const dec = /^(-?\d{1,2}(?:\.\d+)?)\s*[,\s]\s*(-?\d{1,3}(?:\.\d+)?)$/.exec(t);
  if (dec) return checked(Number(dec[1]), Number(dec[2]));
  const part = String.raw`(\d{1,3})\s*°\s*(?:(\d{1,2}(?:\.\d+)?)\s*'\s*)?(?:(\d{1,2}(?:\.\d+)?)\s*"\s*)?([NSEW])`;
  const dms = new RegExp(`^${part}\\s*[,\\s]?\\s*${part}$`, "i").exec(t);
  if (!dms) return null;
  const toDec = (d: string, m?: string, s?: string, h?: string) => {
    const v = Number(d) + Number(m ?? 0) / 60 + Number(s ?? 0) / 3600;
    return /[SW]/i.test(h ?? "") ? -v : v;
  };
  const a = { v: toDec(dms[1]!, dms[2], dms[3], dms[4]), h: dms[4]!.toUpperCase() };
  const b = { v: toDec(dms[5]!, dms[6], dms[7], dms[8]), h: dms[8]!.toUpperCase() };
  const latFirst = "NS".includes(a.h) && "EW".includes(b.h);
  const lngFirst = "EW".includes(a.h) && "NS".includes(b.h);
  if (!latFirst && !lngFirst) return null;
  return latFirst ? checked(a.v, b.v) : checked(b.v, a.v);
}

function checked(lat: number, lng: number) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return null;
  }
  return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
}
