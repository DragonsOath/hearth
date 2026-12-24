import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SharedVaultView, VaultFolder } from "@dragon-control/core";
import { FolderCard, deleteFolderPlan } from "./SharedVaultPanel";

const ALBUM = "11111111-2222-4333-8444-555555555555";
const folder = {
  id: "f1",
  albumId: ALBUM,
  name: "Beach week",
  color: "sky",
  status: "active",
  isDefault: false,
  members: [],
  photos: 3,
  videos: 1,
} as unknown as VaultFolder;
const view = { immich: { serviceId: "immich-1" } } as unknown as SharedVaultView;

type El = ReactElement<{ children?: ReactNode; [k: string]: unknown }>;

/** Every element in a rendered tree, with the elements it sits inside. */
function walk(node: ReactNode, parents: El[] = [], out: { el: El; parents: El[] }[] = []) {
  if (Array.isArray(node)) node.forEach((n: ReactNode) => walk(n, parents, out));
  else if (isValidElement(node)) {
    const el = node as El;
    out.push({ el, parents });
    walk(el.props.children, [...parents, el], out);
  }
  return out;
}

function card(onOpen = vi.fn(), onDelete = vi.fn()) {
  const tree = FolderCard({ view, folder, onOpen, onDelete });
  const all = walk(tree);
  const find = (id: string) => all.find((x) => x.el.props["data-testid"] === id)!;
  return { onOpen, onDelete, open: find("vault-folder"), del: find("vault-folder-delete") };
}

describe("deleting a Shared Vault folder", () => {
  it("is one plan for every button: the same op, the folder's album, a plain title", () => {
    expect(deleteFolderPlan(folder)).toEqual({
      kind: "app-immich-control",
      params: { op: "vault-folder-delete", albumId: ALBUM },
      title: 'Delete the folder "Beach week"',
    });
  });

  it("puts a trash button on each card, named for the folder", () => {
    const { del } = card();
    expect(del).toBeDefined();
    expect(del.el.type).toBe("button");
    expect(del.el.props["aria-label"]).toBe("Delete Beach week");
  });

  it("deletes from the card without opening the folder", () => {
    const { del, open, onOpen, onDelete } = card();
    // Beside the card's own button, never inside it, so the click can't reach it.
    expect(del.parents).not.toContain(open.el);
    const ev = { stopPropagation: vi.fn(), preventDefault: vi.fn() };
    (del.el.props.onClick as (e: typeof ev) => void)(ev);
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
    expect(ev.stopPropagation).toHaveBeenCalled();
  });

  it("still opens the folder from the card itself", () => {
    const { open, onOpen, onDelete } = card();
    (open.el.props.onClick as () => void)();
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onDelete).not.toHaveBeenCalled();
  });
});
