import type { SharedVaultView } from "@dragon-control/core";

/**
 * "Can you set up the shared vault for me" (round two, part E): where Shared Vault's setup stands,
 * as a short checklist Ember reads back, and the next step with what Ember can do for it. The owner
 * only ever approves plans and pastes the Cloudflare token into the secure field; Ember never sees
 * the token or an invite link.
 */
export type VaultSetupKey = "immich" | "cloudflare" | "outside" | "folder" | "invite" | "done";

export interface VaultSetupStatus {
  steps: { key: Exclude<VaultSetupKey, "done">; label: string; done: boolean; detail?: string }[];
  next: VaultSetupKey;
  /** For Ember: what to do now, with which tools (never shown to the owner as is). */
  howTo: string;
  /** Immich older than 4.0: phones can't send videos over 100 MB from outside. */
  immichOld?: string;
  /** For the next steps' calls (ids, never secrets). */
  ids: {
    immichServiceId?: string;
    cloudflareServiceId?: string;
    zone?: string;
    defaultFolderId?: string;
    firstFolderId?: string;
  };
}

export interface VaultSetupInput {
  /** An Immich is installed (or added) on this Hearth, connected or not. */
  immichInstalled: boolean;
  view: Pick<
    SharedVaultView,
    "immich" | "problem" | "folders" | "invites" | "people" | "immichOld"
  >;
  outside: {
    on?: { zone: string; joinHost: string; photosHost: string };
    unfinished?: { joinHost: string; photosHost: string };
    cloudflare: { id: string; name: string }[];
  };
}

export function vaultSetupStatus(i: VaultSetupInput): VaultSetupStatus {
  const { view, outside } = i;
  const active = view.folders.filter((f) => f.status === "active");
  const joinedOrInvited = view.people.length > 0 || view.invites.length > 0;
  const steps: VaultSetupStatus["steps"] = [
    {
      key: "immich",
      label: "Immich, where the photos are kept, connected with its administrator key",
      done: Boolean(view.immich),
      ...(view.immich
        ? view.problem
          ? { detail: `Connected, but it didn't answer just now: ${view.problem}` }
          : {}
        : { detail: i.immichInstalled ? "Installed, not connected yet" : "Not installed" }),
    },
    {
      key: "cloudflare",
      label: "A Cloudflare account, for invite links that work from anywhere",
      done: outside.cloudflare.length > 0 || Boolean(outside.on),
    },
    {
      key: "outside",
      label: "Outside access: a free tunnel to the invite page and Immich, nothing else",
      done: Boolean(outside.on),
      ...(outside.on
        ? {
            detail: `Invites open at ${outside.on.joinHost}; phones send to ${outside.on.photosHost}`,
          }
        : outside.unfinished
          ? { detail: "Only partly set up: turn it off, then set it up again" }
          : {}),
    },
    {
      key: "folder",
      label: "A first folder (an everyday one for family, or an event)",
      done: active.length > 0,
      ...(active.length ? { detail: active.map((f) => f.name).join(", ") } : {}),
    },
    {
      key: "invite",
      label: "Someone invited",
      done: joinedOrInvited,
      ...(joinedOrInvited
        ? {
            detail: `${view.people.length} joined or invited, ${view.invites.length} invite(s) not used yet`,
          }
        : {}),
    },
  ];
  const next = (steps.find((s) => !s.done)?.key ?? "done") as VaultSetupKey;
  const ids: VaultSetupStatus["ids"] = {
    ...(view.immich ? { immichServiceId: view.immich.serviceId } : {}),
    ...(outside.cloudflare[0] ? { cloudflareServiceId: outside.cloudflare[0].id } : {}),
    ...(outside.on ? { zone: outside.on.zone } : {}),
    ...(active.find((f) => f.isDefault)
      ? { defaultFolderId: active.find((f) => f.isDefault)!.id }
      : {}),
    ...(active[0] ? { firstFolderId: active[0].id } : {}),
  };
  const howTo = {
    immich: i.immichInstalled
      ? "Immich is installed but not connected. Open its panel (open_panel) so the owner can add its administrator key in the secure field; you never see the key."
      : "Immich isn't installed. Offer to install it with the usual install plan (propose_job compose-install), then connect it.",
    cloudflare:
      "Explain outside access in two sentences (a free tunnel on the owner's own Cloudflare account, no ports opened at home, Hearth itself stays private), then call open_vault_setup with step outside: Shared Vault opens at Set up outside access, with Make a token on Cloudflare. The owner pastes the token into the secure field there; you never see it. Call vault_setup_status again when they say it's added.",
    outside: outside.unfinished
      ? "Outside access is only partly set up. Get the turn-off steps (hearth_api POST /api/shared-vault/outside/steps {serviceId, turn: off}) and propose them as one plan, then set it up again."
      : "Pick the domain with the owner (GET /api/services/<cloudflareServiceId>/dashboard lists its zones), check names with hearth_api POST /api/shared-vault/outside/names {zone} (it suggests two free ones and says if a name already reaches something), then get the steps with POST /api/shared-vault/outside/steps {serviceId, turn: on, zone, joinHost, photosHost} and propose them as one plan for the owner to approve. Follow the job and say when it's done.",
    folder:
      "Ask what the first folder is for: an everyday one for family photos (isDefault true) or an event (a name and a colour). Propose app-immich-control vault-folder-create for the Immich service; the owner approves it.",
    invite:
      "Ask who to invite and into which folder, then call draft_vault_invite: Shared Vault opens with it filled in and the owner taps Make the invite (only the owner ever sees the link). Explain what they'll see: on Android, Hearth Camera shares their photos and shows everyone's; on an iPhone, the Immich app shows everyone's and a Hearth Shared album shares theirs.",
    done: "Shared Vault is set up. Say what's there in a sentence, and offer another folder or invite.",
  }[next];
  return {
    steps,
    next,
    howTo,
    ...(view.immichOld ? { immichOld: view.immichOld.version } : {}),
    ids,
  };
}
