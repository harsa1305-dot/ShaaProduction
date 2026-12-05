/**
 * Next.js Server Instrumentation hook.
 * Prioritizes IPv4 DNS resolution on Node.js runtimes to prevent IPv6
 * connect timeouts on networks where IPv6 routes to Supabase/APIs stall.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const dns = await import("node:dns");
    dns.setDefaultResultOrder("ipv4first");
  }
}
