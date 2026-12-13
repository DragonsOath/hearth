/**
 * The probe: a short-lived container started inside a torrent app's own network namespace
 * (`docker run --network container:<torrent app>`), so it sees exactly what the torrent app sees:
 * its interfaces and routes, its firewall (read only, which is why it gets NET_ADMIN), and what
 * the internet sees when it asks from in there. It changes nothing and is removed when it ends.
 *
 * netshoot is a widely used network troubleshooting image with ip, iptables (nft and legacy),
 * nft and curl. Pinned, so its tools and their output don't shift under the evaluator.
 */
export const PROBE_IMAGE = "nicolaka/netshoot:v0.13";

/** Where Hearth asks "what's my address?" (plain-text answers), IPv4 and IPv6. */
export const DEFAULT_ECHO = {
  v4: ["https://api.ipify.org", "https://ipv4.icanhazip.com"],
  v6: ["https://api6.ipify.org", "https://ipv6.icanhazip.com"],
};

const q = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

/** The script the probe runs: read-only commands, each in its own "==NAME" section. */
export function probeScript(echo: { v4: string[]; v6: string[] }, nameservers: string[]): string {
  const fetch = (family: 4 | 6, urls: string[]) =>
    `for u in ${urls.map(q).join(" ")}; do r=$(curl -${family} -fsS -m 10 "$u" 2>/dev/null) && { echo "$r"; break; }; done`;
  const ns = nameservers
    .filter((n) => /^[0-9a-fA-F:.]+$/.test(n))
    .map((n) => `echo "ns ${n}"; ip route get ${n} 2>&1 | head -1`)
    .join("; ");
  return [
    "echo ==LINK; ip -d -o link 2>&1",
    "echo ==ADDR; ip -o addr 2>&1",
    "echo ==GET4; for d in 1.1.1.1 8.8.8.8 9.9.9.9; do ip route get $d 2>&1 | head -1; done",
    "echo ==GET6; ip -6 route get 2606:4700:4700::1111 2>&1 | head -1",
    "echo ==IPT; iptables-nft-save -t filter 2>/dev/null || iptables-save -t filter 2>/dev/null",
    "echo ==IPTL; iptables-legacy-save -t filter 2>/dev/null",
    "echo ==IP6T; ip6tables-nft-save -t filter 2>/dev/null || ip6tables-save -t filter 2>/dev/null",
    "echo ==IP6TL; ip6tables-legacy-save -t filter 2>/dev/null",
    "echo ==NFT; nft list ruleset 2>/dev/null",
    `echo ==EXIT4; ${fetch(4, echo.v4)}`,
    `echo ==EXIT6; ${fetch(6, echo.v6)}`,
    `echo ==DNS; ${ns || "true"}`,
    "echo ==END",
  ].join("\n");
}
