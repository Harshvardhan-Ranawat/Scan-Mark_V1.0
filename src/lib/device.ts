const KEY = "scanmark_device_token";

/** Browser-only: returns this device's random token, creating one if needed. */
export function getDeviceToken(): string {
  let t = localStorage.getItem(KEY);
  if (!t) {
    const b = new Uint8Array(24);
    crypto.getRandomValues(b);
    t = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(KEY, t);
  }
  return t;
}
