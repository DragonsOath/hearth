import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ActionKind,
  SharedVaultView,
  StepParams,
  VaultColor,
  VaultCopy,
  VaultEventView,
  VaultInviteMade,
  VaultItemPage,
  VaultNameCheck,
} from "@dragon-control/core";
import { api } from "./api";

/** Shared Vault (12-20): friends and family photo sharing in the owner's Immich. */
export function useSharedVault() {
  return useQuery({
    queryKey: ["shared-vault"],
    queryFn: () => api<SharedVaultView>("GET", "/api/shared-vault"),
    refetchInterval: 30_000,
  });
}

export function useVaultItems(folderId: string, filter: { userId?: string; videos?: boolean }) {
  return useInfiniteQuery({
    queryKey: ["shared-vault", "items", folderId, filter.userId ?? "", filter.videos ? 1 : 0],
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      api<VaultItemPage>(
        "GET",
        `/api/shared-vault/folders/${encodeURIComponent(folderId)}/items?page=${pageParam}${filter.userId ? `&user=${encodeURIComponent(filter.userId)}` : ""}${filter.videos ? "&videos=1" : ""}`,
      ),
    getNextPageParam: (last) => last.next,
  });
}

export interface VaultTvTargets {
  hostPath?: string;
  servers: {
    serviceId: string;
    name: string;
    app: "jellyfin" | "emby" | "plex";
    path?: string;
    reason?: string;
  }[];
}

/** Show on TV: each media server and where it sees the folder's copy. */
export function useVaultTv(folderId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["shared-vault", "tv", folderId],
    queryFn: () =>
      api<VaultTvTargets>("GET", `/api/shared-vault/folders/${encodeURIComponent(folderId)}/tv`),
    enabled,
  });
}

/** The everyday folder grouped into events (Hearth only). */
export function useVaultEvents(folderId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["shared-vault", "events", folderId],
    queryFn: () =>
      api<{ events: VaultEventView[]; partial: boolean }>(
        "GET",
        `/api/shared-vault/folders/${encodeURIComponent(folderId)}/events`,
      ),
    enabled,
  });
}

export function useVaultActions() {
  const qc = useQueryClient();
  const done = () => void qc.invalidateQueries({ queryKey: ["shared-vault"] });
  return {
    setDone: useMutation({
      mutationFn: (b: { folderId: string; done: boolean }) =>
        api("PUT", `/api/shared-vault/folders/${encodeURIComponent(b.folderId)}/done`, {
          done: b.done,
        }),
      onSuccess: done,
    }),
    setColor: useMutation({
      mutationFn: (b: { folderId: string; color: VaultColor }) =>
        api("PUT", `/api/shared-vault/folders/${encodeURIComponent(b.folderId)}/color`, {
          color: b.color,
        }),
      onSuccess: done,
    }),
    startCopy: useMutation({
      mutationFn: (b: { folderId: string; rootId: string }) =>
        api<VaultCopy>("POST", `/api/shared-vault/folders/${encodeURIComponent(b.folderId)}/copy`, {
          rootId: b.rootId,
        }),
      onSuccess: done,
    }),
    stopCopy: useMutation({
      mutationFn: (folderId: string) =>
        api("DELETE", `/api/shared-vault/folders/${encodeURIComponent(folderId)}/copy`),
      onSuccess: done,
    }),
    nameEvent: useMutation({
      mutationFn: (b: { eventId: string; name: string | null }) =>
        api("PUT", `/api/shared-vault/events/${encodeURIComponent(b.eventId)}/name`, {
          name: b.name,
        }),
      onSuccess: done,
    }),
    nameItem: useMutation({
      mutationFn: (b: { folderId: string; assetId: string; name: string | null }) =>
        api(
          "PUT",
          `/api/shared-vault/folders/${encodeURIComponent(b.folderId)}/items/${encodeURIComponent(b.assetId)}/name`,
          { name: b.name },
        ),
      onSuccess: done,
    }),
    invite: useMutation({
      mutationFn: (b: { folderId: string; name?: string; personId?: string }) =>
        api<VaultInviteMade>("POST", "/api/shared-vault/invites", b),
      onSuccess: done,
    }),
    cancelInvite: useMutation({
      mutationFn: (id: string) =>
        api("DELETE", `/api/shared-vault/invites/${encodeURIComponent(id)}`),
      onSuccess: done,
    }),
  };
}

/** A picture from the folder's Immich, through Hearth (Immich's key stays on the server). */
export const vaultThumb = (serviceId: string, assetId: string, size?: "preview") =>
  `/api/services/${encodeURIComponent(serviceId)}/dashboard/immich-thumb?asset=${encodeURIComponent(assetId)}${size ? `&size=${size}` : ""}`;
export const vaultVideo = (folderId: string, assetId: string) =>
  `/api/shared-vault/folders/${encodeURIComponent(folderId)}/video/${encodeURIComponent(assetId)}`;
export const vaultOriginal = (folderId: string, assetId: string) =>
  `/api/shared-vault/folders/${encodeURIComponent(folderId)}/original/${encodeURIComponent(assetId)}`;

export interface VaultOutside {
  on?: { zone: string; joinHost: string; photosHost: string; at: string };
  /** Set up only part way (or not fully turned off): turning it off removes what Hearth made. */
  unfinished?: { joinHost: string; photosHost: string };
  cloudflare: { id: string; name: string }[];
}

/** Shared Vault's outside access: on or off, and the Cloudflare accounts Hearth has. */
export function useVaultOutside() {
  return useQuery({
    queryKey: ["shared-vault", "outside"],
    queryFn: () => api<VaultOutside>("GET", "/api/shared-vault/outside"),
    refetchInterval: 30_000,
  });
}

/** The protected steps that turn outside access on or off (the owner approves them). */
export function vaultOutsideSteps(b: {
  serviceId: string;
  turn: "on" | "off";
  zone?: string;
  joinHost?: string;
  photosHost?: string;
  inUseOk?: string[];
}) {
  return api<{ steps: { kind: ActionKind; serviceId: string; params: StepParams }[] }>(
    "POST",
    "/api/shared-vault/outside/steps",
    b,
  );
}

/**
 * Outside access's two addresses: with only the domain, two names nothing uses yet; with names,
 * whether each already reaches something (a wildcard, a site at home).
 */
export function vaultOutsideNames(b: { zone: string; joinHost?: string; photosHost?: string }) {
  return api<{ join?: VaultNameCheck; photos?: VaultNameCheck }>(
    "POST",
    "/api/shared-vault/outside/names",
    b,
  );
}

/** Cloudflare added to Hearth with its API token (the token goes straight into Secure Vault). */
export async function addCloudflare(token: string) {
  const svc = await api<{ id: string }>("POST", "/api/services", {
    name: "Cloudflare",
    kind: "web",
    address: "https://api.cloudflare.com",
    category: "Network",
  });
  await api("POST", "/api/vault/secrets", {
    name: "Cloudflare API token",
    kind: "api-key",
    tier: "automation",
    scope: "approved-changes",
    serviceId: svc.id,
    value: token,
  });
  return svc.id;
}
