import { createServerFn } from "@tanstack/react-start";

/**
 * Local testing helper: when the app is opened on localhost, returns this machine's LAN
 * address (same port) so QR codes open on phones in the same Wi-Fi. Returns null when the
 * app is opened on any other host, and in production (no network interfaces on Workers).
 */
export const lanOrigin = createServerFn({ method: "GET" }).handler(async () => {
  const { getRequest } = await import("@tanstack/react-start/server");
  const url = new URL(getRequest().url);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return { origin: null };
  try {
    const os = await import("node:os");
    const addrs = Object.values(os.networkInterfaces())
      .flat()
      .filter((a) => a && a.family === "IPv4" && !a.internal)
      .map((a) => a!.address);
    // Prefer typical home/office LAN ranges over VPN/docker addresses.
    const ip =
      addrs.find((a) => a.startsWith("192.168.")) ??
      addrs.find((a) => a.startsWith("10.")) ??
      addrs.find((a) => /^172\.(1[6-9]|2\d|3[01])\./.test(a)) ??
      addrs[0];
    return { origin: ip ? `${url.protocol}//${ip}${url.port ? `:${url.port}` : ""}` : null };
  } catch {
    return { origin: null };
  }
});
