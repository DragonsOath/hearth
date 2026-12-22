import { describe, expect, it } from "vitest";
import type { VaultFolder } from "@dragon-control/core";
import { vaultSetupStatus, type VaultSetupInput } from "./setup";

const folder = (name: string, isDefault = false): VaultFolder =>
  ({
    id: `f-${name}`,
    albumId: `a-${name}`,
    name,
    color: "plain",
    status: "active",
    ...(isDefault ? { isDefault: true } : {}),
    photos: 0,
    videos: 0,
    members: [],
    createdAt: "2026-12-21T00:00:00Z",
  }) as VaultFolder;

const start = (over: Partial<VaultSetupInput> = {}): VaultSetupInput => ({
  immichInstalled: false,
  view: { folders: [], people: [], invites: [] },
  outside: { cloudflare: [] },
  ...over,
});

describe("Shared Vault setup with Ember: where it stands, and the next step", () => {
  it("walks Immich, Cloudflare, outside access, a folder, an invite, in that order", () => {
    expect(vaultSetupStatus(start()).next).toBe("immich");
    expect(vaultSetupStatus(start()).howTo).toMatch(/install it/);
    expect(vaultSetupStatus(start({ immichInstalled: true })).howTo).toMatch(/administrator key/);

    const immich = { immich: { serviceId: "im", name: "Immich" } };
    const s1 = vaultSetupStatus(start({ view: { ...start().view, ...immich } }));
    expect(s1.next).toBe("cloudflare");
    expect(s1.howTo).toMatch(/open_vault_setup/);
    expect(s1.howTo).toMatch(/never see it/);

    const cf = { cloudflare: [{ id: "cf", name: "Cloudflare" }] };
    const s2 = vaultSetupStatus(start({ view: { ...start().view, ...immich }, outside: cf }));
    expect(s2.next).toBe("outside");
    expect(s2.howTo).toMatch(/outside\/names/);
    expect(s2.ids).toEqual({ immichServiceId: "im", cloudflareServiceId: "cf" });

    const on = {
      ...cf,
      on: {
        zone: "example.com",
        joinHost: "vault.example.com",
        photosHost: "vault-photos.example.com",
      },
    };
    const s3 = vaultSetupStatus(start({ view: { ...start().view, ...immich }, outside: on }));
    expect(s3.next).toBe("folder");
    expect(s3.ids.zone).toBe("example.com");

    const withFolder = { ...start().view, ...immich, folders: [folder("Family", true)] };
    const s4 = vaultSetupStatus(start({ view: withFolder, outside: on }));
    expect(s4.next).toBe("invite");
    expect(s4.howTo).toMatch(/draft_vault_invite/);
    expect(s4.ids.defaultFolderId).toBe("f-Family");

    const invited = {
      ...withFolder,
      invites: [{ id: "i1" }] as unknown as VaultSetupInput["view"]["invites"],
    };
    const s5 = vaultSetupStatus(start({ view: invited, outside: on }));
    expect(s5.next).toBe("done");
    expect(s5.steps.every((s) => s.done)).toBe(true);
  });

  it("a partly set up tunnel is turned off first, and an old Immich is mentioned", () => {
    const s = vaultSetupStatus(
      start({
        view: {
          ...start().view,
          immich: { serviceId: "im", name: "Immich" },
          immichOld: { version: "3.2.4" },
        },
        outside: {
          cloudflare: [{ id: "cf", name: "Cloudflare" }],
          unfinished: { joinHost: "vault.example.com", photosHost: "vault-photos.example.com" },
        },
      }),
    );
    expect(s.next).toBe("outside");
    expect(s.howTo).toMatch(/turn: off/);
    expect(s.immichOld).toBe("3.2.4");
  });
});
