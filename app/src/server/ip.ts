// Resolve the client IP address behind a reverse proxy and, when present, Cloudflare.
import { BlockList, isIPv4, isIPv6 } from "node:net"

// https://www.cloudflare.com/ips/ (fetched Dec 2026)
const CF_V4 = ["173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18",
  "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15",
  "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22"]
const CF_V6 = ["2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32",
  "2a06:98c0::/29", "2c0f:f248::/32"]

const cloudflare = new BlockList()
for (const c of CF_V4) {
  const [net, bits] = c.split("/")
  cloudflare.addSubnet(net, Number(bits), "ipv4")
}
for (const c of CF_V6) {
  const [net, bits] = c.split("/")
  cloudflare.addSubnet(net, Number(bits), "ipv6")
}

function isCloudflare(ip: string): boolean {
  const plain = ip.replace(/^::ffff:/, "")
  if (isIPv4(plain)) return cloudflare.check(plain, "ipv4")
  if (isIPv6(ip)) return cloudflare.check(ip, "ipv6")
  return false
}

/**
 * The client's address. The reverse proxy appends the peer address to X-Forwarded-For, so the last
 * entry is the real peer; earlier entries are client-supplied and ignored. When that peer is a
 * Cloudflare edge, CF-Connecting-IP holds the visitor (Cloudflare overwrites it, so it cannot be
 * forged through Cloudflare, and direct requests do not come from its IP ranges).
 */
export function clientIp(request: Request): string {
  const xff = request.headers.get("x-forwarded-for")
  const parts = xff ? xff.split(",").map((s) => s.trim()).filter(Boolean) : []
  const peer = parts.length ? parts[parts.length - 1] : request.headers.get("x-real-ip")?.trim() || "unknown"
  if (isCloudflare(peer)) {
    const cf = request.headers.get("cf-connecting-ip")?.trim()
    if (cf && (isIPv4(cf) || isIPv6(cf))) return cf
  }
  return peer
}
