import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../data/api";
import { ConfirmIdentity } from "../../pages/auth/ConfirmIdentity";
import { Button } from "../ui";

/**
 * Settings > Security, Your network (security checklist F8). Facts about the owner's network,
 * not a strength, so no preset sets them. A web address with no proxy information counts as the
 * internet unless it is listed here as a name used at home; a reverse proxy's own address lets
 * Hearth trust what that proxy says about where a visitor is.
 */

interface NetworkRules {
  homeNames: string[];
  proxyAddresses: string[];
}

const toList = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);

export function SecurityNetwork() {
  const rules = useQuery({
    queryKey: ["security-network"],
    queryFn: () => api<NetworkRules>("GET", "/api/security/network"),
  });
  if (!rules.data) return null;
  // Starts again from what is saved whenever that changes.
  return <NetworkForm key={JSON.stringify(rules.data)} saved={rules.data} />;
}

function NetworkForm({ saved: initial }: { saved: NetworkRules }) {
  const qc = useQueryClient();
  const [names, setNames] = useState(initial.homeNames.join("\n"));
  const [proxies, setProxies] = useState(initial.proxyAddresses.join("\n"));
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      api<NetworkRules>("PUT", "/api/security/network", {
        homeNames: toList(names),
        proxyAddresses: toList(proxies),
      }),
    onMutate: () => {
      setError(undefined);
      setSaved(false);
    },
    onError: (e) => {
      const message = e instanceof Error ? e.message : String(e);
      if (/Confirm it's you/i.test(message)) setConfirming(true);
      else setError(message);
    },
    onSuccess: () => {
      setSaved(true);
      void qc.invalidateQueries({ queryKey: ["security-network"] });
    },
  });
  return (
    <section
      className="space-y-3"
      data-testid="security-network"
      aria-labelledby="security-network-title"
    >
      <h3 id="security-network-title" className="text-[0.95rem] text-ink">
        Your network
      </h3>
      <p className="text-[0.82rem] leading-relaxed text-muted">
        Hearth treats a web address it doesn&apos;t know as the internet. Leave these empty unless
        Hearth told you to add something here.
      </p>
      <label className="block">
        <span className="text-[0.86rem] text-ink">Names used at home</span>
        <span className="mt-0.5 block text-[0.78rem] text-muted">
          Web addresses that point straight at Hearth on your home network, one per line.
        </span>
        <textarea
          value={names}
          onChange={(e) => setNames(e.target.value)}
          rows={2}
          spellCheck={false}
          placeholder="hearth.example.com"
          className="mt-1.5 w-full rounded-xl border border-line bg-panel px-3 py-2 font-mono text-[0.84rem] text-ink"
          data-testid="security-home-names"
        />
      </label>
      <label className="block">
        <span className="text-[0.86rem] text-ink">My proxy&apos;s address</span>
        <span className="mt-0.5 block text-[0.78rem] text-muted">
          The local address of a reverse proxy in front of Hearth (Caddy, Nginx), one per line.
        </span>
        <textarea
          value={proxies}
          onChange={(e) => setProxies(e.target.value)}
          rows={2}
          spellCheck={false}
          placeholder="192.168.1.2"
          className="mt-1.5 w-full rounded-xl border border-line bg-panel px-3 py-2 font-mono text-[0.84rem] text-ink"
          data-testid="security-proxy-addresses"
        />
      </label>
      {confirming && (
        <ConfirmIdentity
          reason="Confirm it's you to change your network settings."
          onConfirmed={() => {
            setConfirming(false);
            save.mutate();
          }}
        />
      )}
      {error && (
        <p role="alert" className="text-[0.84rem] text-bad">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          disabled={save.isPending}
          onClick={() => save.mutate()}
          data-testid="security-network-save"
        >
          {save.isPending ? "Saving..." : "Save"}
        </Button>
        {saved && (
          <span role="status" className="text-[0.82rem] text-live">
            Saved.
          </span>
        )}
      </div>
    </section>
  );
}
