import { describe, expect, it } from "vitest";
import { inviteDraft } from "./SharedVaultPanel";

const F = "11111111-2222-4333-8444-555555555555";

describe("Ember's drafted invite (draft_vault_invite)", () => {
  it("reads a new person's name, or someone to invite again", () => {
    expect(inviteDraft(`invite:${F}:n:Aunt%20Mindy`)).toEqual({ folderId: F, name: "Aunt Mindy" });
    expect(inviteDraft(`invite:${F}:p:${F}`)).toEqual({ folderId: F, personId: F });
  });

  it("ignores anything else, and never throws on a broken name", () => {
    expect(inviteDraft(undefined)).toBeUndefined();
    expect(inviteDraft("torrents")).toBeUndefined();
    expect(inviteDraft(`invite:not-a-folder:n:x`)).toBeUndefined();
    expect(inviteDraft(`invite:${F}:n:%E0%A4%A`)).toEqual({ folderId: F, name: "" });
  });
});
