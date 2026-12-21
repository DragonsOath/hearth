import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
  type AuthenticationResponseJSON,
} from "@simplewebauthn/server";
import type { RequestOrigin } from "../auth/service";
import type { DbHandle } from "../db/client";
import * as t from "../db/schema";
import { type DriveAction, driveRequest } from "../storage/drive-health";
import {
  fingerprint,
  rootChallenge,
  type OperationName,
  type OwnerApproval,
  type Params,
  type RootItem,
} from "../elevated/protocol";
import { ConflictError, InvalidRequestError, NotFoundError } from "../store/errors";

/**
 * F31: the owner's passkey signs root actions. Actions a plan knows when it is approved are
 * signed with that one tap (remember); a step that only works out its root action while running
 * waits here for one more tap (ask), showing exactly what it will do. Hearth checks the signature
 * too, so a wrong passkey can be tried again, but the root helper's own check is what counts.
 */

export interface PendingRoot {
  id: string;
  jobId: string;
  step: number;
  items: RootItem[];
  /** Each action in plain words, as shown beside the button. */
  what: string[];
  createdAt: string;
  /** When the step stops waiting and nothing is done. */
  until: string;
}

export type SignResult = OwnerApproval | { refused: string };

/** The passkeys the root helper trusts (from its status), or undefined when it doesn't say. */
export type TrustedKeys = () => Promise<{ id: string; rpId: string; name: string }[] | undefined>;

/** How long a running step waits for the owner's tap. */
export const ROOT_WAIT_MS = 15 * 60_000;
/** How long a tap given when approving a plan may be used: the root helper allows an hour. */
export const PLAN_SIGN_MS = 60 * 60_000 - 60_000;

/**
 * The root actions a step will ask for, when they are known before it runs (so the tap that
 * approves the plan can sign them). Steps not listed work theirs out while running and ask then.
 */
export function rootPreview(
  kind: string,
  params?: unknown,
): { op: OperationName; params: Params }[] {
  if (kind === "build-docker") return [{ op: "docker.install", params: {} }];
  if (kind === "build-tailscale") return [{ op: "tailscale.install", params: {} }];
  if (kind === "storage-drive") {
    // Known when the plan is approved: exactly the request the step will send.
    const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
    const action = p.action as DriveAction;
    if (!["test-short", "test-long", "test-abort", "speed", "monitor-setup"].includes(action))
      return [];
    return [driveRequest(action, typeof p.device === "string" ? p.device : undefined)];
  }
  return [];
}

export class RootApprovals {
  private readonly pending = new Map<
    string,
    PendingRoot & { resolve: (r: SignResult) => void; timer: NodeJS.Timeout }
  >();
  private readonly signed = new Map<string, OwnerApproval[]>();
  /** The actions offered for signing when a plan is approved, until it is. */
  private readonly staged = new Map<string, { items: RootItem[]; at: number }>();

  constructor(
    private readonly handle: DbHandle,
    private readonly trusted: TrustedKeys,
    private readonly opts: { waitMs?: number; now?: () => number; onChange?: () => void } = {},
  ) {}

  private now() {
    return this.opts.now?.() ?? Date.now();
  }

  /** Approval-time signatures for a plan, kept while any of their actions is still valid. */
  remember(jobId: string, approval: OwnerApproval) {
    const now = this.now();
    for (const [id, list] of this.signed) {
      const live = list.filter((a) => a.items.some((x) => Date.parse(x.expiresAt) > now));
      if (live.length) this.signed.set(id, live);
      else this.signed.delete(id);
    }
    this.signed.set(jobId, [...(this.signed.get(jobId) ?? []), approval]);
  }

  /**
   * The root actions a plan will ask for that are known now, ready for the tap that approves
   * it; none when nothing is known in advance (its steps then ask while running).
   */
  stage(
    jobId: string,
    steps: { seq: number; kind: string; params?: unknown; status?: string }[],
  ): { items: RootItem[]; what: string[] } {
    const expiresAt = new Date(this.now() + PLAN_SIGN_MS).toISOString();
    const items: RootItem[] = [];
    const what: string[] = [];
    for (const st of steps) {
      if (st.status && st.status !== "pending") continue;
      for (const r of rootPreview(st.kind, st.params)) {
        items.push({
          op: r.op,
          fingerprint: fingerprint(r.op, r.params),
          jobId,
          step: st.seq,
          expiresAt,
        });
        what.push(
          r.op === "docker.install"
            ? "Install Docker"
            : r.op === "tailscale.install"
              ? "Install Tailscale"
              : r.op === "drive.test"
                ? `${r.params.test === "abort" ? "Stop the self-test on" : r.params.test === "long" ? "Full surface test of" : "Quick self-test of"} ${String(r.params.device)}`
                : r.op === "drive.speed"
                  ? `Read speed test of ${String(r.params.device)}`
                  : r.op === "drive.monitor"
                    ? "Install smartmontools and switch on smartd"
                    : r.op,
        );
      }
    }
    if (items.length) this.staged.set(jobId, { items, at: this.now() });
    else this.staged.delete(jobId);
    return { items, what };
  }

  /** The tap that approves a plan, over the actions staged for it. */
  async confirmPlan(jobId: string, where: RequestOrigin, response: AuthenticationResponseJSON) {
    const st = this.staged.get(jobId);
    if (!st || this.now() - st.at > 10 * 60_000)
      throw new ConflictError("The passkey request for this plan expired. Approve it again.");
    const approval = await this.verify(st.items, where, response);
    this.staged.delete(jobId);
    this.remember(jobId, approval);
  }

  forget(jobId: string) {
    this.signed.delete(jobId);
    for (const p of this.pending.values())
      if (p.jobId === jobId) this.settle(p.id, { refused: "The plan ended before you approved." });
  }

  /** A signature the owner already gave that covers exactly this action, while it is valid. */
  find(item: RootItem): OwnerApproval | undefined {
    const now = this.now();
    return this.signed
      .get(item.jobId)
      ?.find((a) =>
        a.items.some(
          (x) =>
            x.op === item.op &&
            x.fingerprint === item.fingerprint &&
            x.step === item.step &&
            Date.parse(x.expiresAt) > now,
        ),
      );
  }

  /** Waits for the owner to sign these actions, or says why they weren't. */
  ask(jobId: string, step: number, items: RootItem[], what: string[]): Promise<SignResult> {
    const id = randomBytes(12).toString("hex");
    const wait = this.opts.waitMs ?? ROOT_WAIT_MS;
    return new Promise<SignResult>((resolve) => {
      const timer = setTimeout(
        () =>
          this.settle(id, {
            refused: `Hearth waited ${Math.round(wait / 60_000)} minutes for your passkey, so nothing was changed. Run the plan again when you can approve it.`,
          }),
        wait,
      );
      timer.unref?.();
      this.pending.set(id, {
        id,
        jobId,
        step,
        items,
        what,
        createdAt: new Date(this.now()).toISOString(),
        until: new Date(this.now() + wait).toISOString(),
        resolve,
        timer,
      });
      this.opts.onChange?.();
    });
  }

  list(): PendingRoot[] {
    return [...this.pending.values()].map(({ resolve: _r, timer: _t, ...p }) => p);
  }

  decline(id: string) {
    if (!this.pending.has(id)) throw new NotFoundError("That request is no longer waiting.");
    this.settle(id, { refused: "You declined this root action, so nothing was changed." });
  }

  private settle(id: string, r: SignResult) {
    const p = this.pending.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(id);
    p.resolve(r);
    this.opts.onChange?.();
  }

  /** The trusted passkeys usable at this address. */
  private async usable(where: RequestOrigin) {
    const keys = await this.trusted();
    if (!keys?.length)
      throw new ConflictError(
        "No passkey is trusted for root actions yet. Run the root setup step again to choose yours.",
      );
    const here = keys.filter((k) => k.rpId === where.rpId);
    if (!here.length)
      throw new ConflictError(
        `Your trusted passkeys work at ${[...new Set(keys.map((k) => k.rpId))].join(", ")}. Open Hearth there to approve.`,
      );
    return here;
  }

  /** The browser's passkey request for these actions: its challenge is their hash. */
  async options(items: RootItem[], where: RequestOrigin) {
    const keys = await this.usable(where);
    return generateAuthenticationOptions({
      rpID: where.rpId,
      challenge: Buffer.from(rootChallenge(items), "base64url"),
      userVerification: "required",
      allowCredentials: keys.map((k) => ({ id: k.id })),
    });
  }

  /** Checks the owner's tap over these actions and turns it into what the root helper reads. */
  async verify(
    items: RootItem[],
    where: RequestOrigin,
    response: AuthenticationResponseJSON,
  ): Promise<OwnerApproval> {
    const keys = await this.usable(where);
    if (!response || typeof response.id !== "string" || !keys.some((k) => k.id === response.id))
      throw new InvalidRequestError("Use a passkey the root setup step trusted.");
    const { db } = this.handle;
    const row = await db.select().from(t.passkeys).where(eq(t.passkeys.id, response.id)).get();
    if (!row) throw new InvalidRequestError("That passkey is no longer in Hearth.");
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: rootChallenge(items),
      expectedOrigin: where.origin,
      expectedRPID: row.rpId,
      requireUserVerification: true,
      credential: {
        id: row.id,
        publicKey: Buffer.from(row.publicKey, "base64url"),
        counter: row.counter,
        transports: row.transports as never,
      },
    }).catch((e: unknown) => {
      // Shown to the owner as "could not be verified"; the reason (origin, counter) is logged.
      console.warn(
        `Hearth: a root approval passkey failed to verify: ${e instanceof Error ? e.message : String(e)}`,
      );
      return { verified: false as const, authenticationInfo: undefined };
    });
    if (!result.verified)
      throw new InvalidRequestError("The passkey could not be verified. Try again.");
    await db
      .update(t.passkeys)
      .set({ counter: result.authenticationInfo.newCounter })
      .where(eq(t.passkeys.id, row.id));
    return {
      items,
      assertion: {
        credentialId: response.id,
        authenticatorData: response.response.authenticatorData,
        clientDataJSON: response.response.clientDataJSON,
        signature: response.response.signature,
      },
    };
  }

  /** The owner signed a waiting request. */
  async sign(id: string, where: RequestOrigin, response: AuthenticationResponseJSON) {
    const p = this.pending.get(id);
    if (!p) throw new NotFoundError("That request is no longer waiting.");
    const approval = await this.verify(p.items, where, response);
    this.settle(id, approval);
  }

  pendingItems(id: string): RootItem[] {
    const p = this.pending.get(id);
    if (!p) throw new NotFoundError("That request is no longer waiting.");
    return p.items;
  }
}
