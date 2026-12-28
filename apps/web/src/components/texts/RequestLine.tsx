import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { ArrowDownLeft, ArrowUpRight, Smartphone, Trash2 } from "lucide-react";
import {
  TEXT_REQUEST_APPROVED_QUIET,
  TEXT_REQUEST_PICTURES,
  TEXT_REQUEST_PICTURE_WORDING,
  TEXT_REQUEST_WAITING,
  TEXT_REQUEST_WORDING,
  TEXT_REQUEST_WORDING_NAMES,
  arrivalText,
  fillWording,
  phoneSawWords,
  readingWords,
  serverNameHint,
  isPersonNumber,
  showPhone,
  textRequestTitle,
  type PhoneSaw,
  type RequestLineView,
  type TextLogEntry,
  type TextRequest,
  type TextRequestState,
  type TextRequestPicture,
  type TextRequestWording,
} from "@dragon-control/core";
import {
  type AppLineStatus,
  type HearthAppRequestLine,
  appLineStatus,
  arrivalPreview,
  hearthAppLine,
  inOlderHearthApp,
  textPicture,
  useAddTextPerson,
  useCheckArrivals,
  useConnectPhone,
  useDisconnectPhone,
  useDiscordLink,
  useRemoveTextPerson,
  useTextPersonWatch,
  useRequestLine,
  useSaveRequestLine,
  useTestText,
  type SettingsPatch,
} from "../../data/textRequests";
import { ApiError } from "../../data/api";
import { useAuthStatus } from "../../data/auth";
import { hearthAppAddresses, signInAddresses, useDeviceCode } from "../../data/devices";
import { shortAgo } from "../../lib/format";
import { ConfirmIdentity } from "../../pages/auth/ConfirmIdentity";
import { Button, Panel, Section, Segmented, Skeleton, Switch, Tag, cx } from "../ui";
import { TextRequestCard } from "./TextRequestCard";

/**
 * Settings > Request line (docs/design/TEXT_REQUESTS.md). Friends and family text what they want
 * to watch, the Hearth app on an Android phone passes the text on, and each ask becomes one
 * approval. Everyday things first (on or off, what waits, who may text); how it answers, where
 * else it can be approved and a test come after.
 */

const input =
  "min-h-11 w-full rounded-lg border border-line-strong bg-raised px-3 text-[0.9rem] text-ink placeholder:text-faint focus:border-gold/60 focus:outline-none";

export const STATE_WORDS: Record<TextRequestState, string> = {
  unknown: "Unknown number",
  asking: "Ember asked them a question",
  waiting: "Ember's next question for them",
  pending: "Waiting for you",
  have: "Already have it",
  approved: "Approved, being requested",
  requested: "Requested",
  ready: "Arrived",
  declined: "Declined",
  failed: "Didn't work",
  expired: "Expired",
  dismissed: "Closed",
};

export const LOG_WORDS: Record<TextLogEntry["status"], string> = {
  read: "Read",
  ignored: "Not a request, not kept",
  limited: "Too many texts, dropped",
  queued: "Waiting for the phone",
  sent: "Sent",
  failed: "Not sent",
  test: "Test, not sent",
};

/** What a test text led to, in one sentence. */
export function testOutcome(outcome: string): string {
  switch (outcome) {
    case "pending":
      return "Ember understood it. The approval is waiting at the top of this page.";
    case "asked":
      return "Ember would text back one question. It is in the list below, and was not sent.";
    case "have":
      return "You already have it or it is already requested, so Ember would just say so.";
    case "unknown":
      return "That number is not on your list, so it waits at the top of this page for Allow or Block.";
    case "ignored":
      return "Ember did not read that as a request, so nothing happened. That is what should happen to ordinary conversation.";
    case "blocked":
      return "That number is blocked, so nothing happened.";
    case "not-a-person":
      return "That is not a number a person texts from, so it was not read.";
    case "decided":
      return "That was read as your answer to the newest request.";
    case "failed":
      return "It did not work. The reason is in the list below.";
    default:
      return "Nothing happened.";
  }
}

function Row({
  label,
  hint,
  children,
  wide,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <p className="text-[0.95rem] text-ink">{label}</p>
        {hint && <p className="text-[0.8rem] leading-relaxed text-faint">{hint}</p>}
      </div>
      <div className={cx("shrink-0", wide ? "sm:w-[24rem]" : "sm:w-auto")}>{children}</div>
    </div>
  );
}

function Ready({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2.5 text-[0.86rem] leading-relaxed text-muted">
      <span
        className={cx("mt-[0.45rem] h-2 w-2 shrink-0 rounded-full", ok ? "bg-ok" : "bg-warn")}
        aria-hidden="true"
      />
      <span>
        <span className="sr-only">{ok ? "Ready: " : "Needs you: "}</span>
        {children}
      </span>
    </li>
  );
}

/** A label that changes with what is happening: the new words rise in. */
function Swap({ children, at }: { children: ReactNode; at: string }) {
  return (
    <span key={at} className="tr-swap">
      {children}
    </span>
  );
}

/* ---------- the phone ---------- */

/**
 * The app reaches Hearth through its internet address, where the Request line cannot run (the
 * phone's key only works at home or over Tailscale). One tap moves the app to the home address
 * and signs it in there with a fresh one-time code; then "Use this phone" works.
 */
function UseHomeAddress({ phone }: { phone: string }) {
  const where = hearthAppAddresses();
  const code = useDeviceCode();
  const [confirming, setConfirming] = useState(false);
  const [none, setNone] = useState(false);
  const go = () =>
    code.mutate("device", {
      onSuccess: (d) => {
        const homes = signInAddresses(d.addresses).map((a) => a.url);
        if (!homes.length) return setNone(true);
        where?.rememberHomes?.(JSON.stringify(homes));
        where?.useHome?.(d.code);
      },
      onError: (e) => {
        if (e instanceof ApiError && e.status === 403) setConfirming(true);
      },
    });
  return (
    <div className="mt-4 border-t border-line pt-4" data-testid="request-line-internet">
      <p className="mb-1 text-[0.86rem] text-ink">This app is on your Hearth's internet address</p>
      <p className="mb-3 text-[0.82rem] leading-relaxed text-muted">
        The Request line only works on your home network or over Tailscale, where {phone} reaches
        Hearth directly{where?.address() ? ` (it is using ${where.address()} now)` : ""}. Switch
        this app to Hearth's home address, then press Use this phone there. {phone} has to be on
        your home Wi-Fi, or have Tailscale on.
      </p>
      {confirming ? (
        <div className="max-w-md">
          <ConfirmIdentity
            reason="Confirm it's you to move this app to the home address."
            onConfirmed={() => {
              setConfirming(false);
              go();
            }}
          />
        </div>
      ) : where?.useHome ? (
        <Button tone="primary" disabled={code.isPending} onClick={go}>
          <Swap at={code.isPending ? "b" : "a"}>
            {code.isPending ? "Finding the home address" : "Use the home address instead"}
          </Swap>
        </Button>
      ) : (
        <p className="text-[0.82rem] leading-relaxed text-muted">
          Update the Hearth app on this phone, or disconnect it (Settings, PCs and devices) and
          connect again with your Hearth's home address, like http://192.168.1.10:7600.
        </p>
      )}
      {none && (
        <p role="alert" className="mt-2 text-[0.8rem] text-bad">
          Hearth is not open to your home network, so there is no home address to switch to. Open
          Hearth on its own PC, go to Settings, PCs and devices, and open it to your home network.
        </p>
      )}
      {code.error &&
        !confirming &&
        !(code.error instanceof ApiError && code.error.status === 403) && (
          <p role="alert" className="mt-2 text-[0.8rem] text-bad">
            {code.error.message}
          </p>
        )}
      {where?.changeAddress && (
        <p className="mt-3 text-[0.78rem] text-faint">
          Or{" "}
          <button
            type="button"
            className="min-h-11 text-gold underline underline-offset-2"
            onClick={() => where.changeAddress?.()}
          >
            type the address yourself
          </button>
          .
        </p>
      )}
    </div>
  );
}

/** "Add 'Mom' to Who can ask" from the phone's list: fills in the name there. */
const ADD_PERSON_EVENT = "hearth:text-person-prefill";

/**
 * "Last messages the phone saw": who each message notification was from and why it was or was
 * not passed on, as the phone said with its last check. Never what anyone said. A fix sits next
 * to a message when there is one.
 */
function PhoneSawList({
  saw,
  chat,
  app,
  status,
}: {
  saw: PhoneSaw;
  /** Notification access is allowed on the phone. */
  chat: boolean;
  /** The Hearth app on the phone itself, with the line on: fixes there are one tap. */
  app?: HearthAppRequestLine;
  status?: AppLineStatus;
}) {
  // The app's own answer is newer than the phone's last check.
  const contacts = status?.contacts ?? saw.contacts;
  const listening = status?.listening ?? saw.listening;
  return (
    <div className="mt-4 border-t border-line pt-4" data-testid="request-line-saw">
      {chat && !listening && (
        <div
          className="mb-3 rounded-lg border border-warn/40 bg-warn/5 p-3"
          data-testid="request-line-not-listening"
        >
          <p className="text-[0.82rem] leading-relaxed text-ink">
            Notification access is on, but Android has not started Hearth's message reader, so no
            message is seen. On the phone, turn notification access for Hearth off and on again.
          </p>
          {app?.requestLineChat && (
            <Button tone="outline" className="mt-2" onClick={() => app.requestLineChat?.()}>
              Open notification access
            </Button>
          )}
        </div>
      )}
      <p className="text-[0.86rem] text-ink">Last messages the phone saw</p>
      {saw.messages.length === 0 ? (
        <p className="mt-1 text-[0.8rem] leading-relaxed text-faint">
          None yet. Send this phone a message from another phone, and it shows up here within a
          minute.
        </p>
      ) : (
        <ul className="mt-1 divide-y divide-line" data-testid="request-line-saw-list">
          {saw.messages.map((m) => {
            const w = phoneSawWords(m, { contacts });
            return (
              <li
                key={`${m.at}-${m.reason}-${m.sender ?? ""}`}
                // The words take the full width and the fix sits under them: side by side on a
                // phone, the words were squeezed to one per line (owner 12-27).
                className="flex flex-col items-start gap-2 py-2"
                data-testid="request-line-saw-item"
              >
                <p
                  className={cx(
                    "w-full text-[0.8rem] leading-relaxed",
                    w.ok ? "text-faint" : "text-ink",
                  )}
                >
                  <span className="text-faint tabular">{shortAgo(m.at)} ago</span>
                  {" · "}
                  {w.text}
                  {m.count && m.count > 1 ? ` (${m.count} times)` : ""}
                  {w.fix?.kind === "contacts" && !app?.requestLineContacts && (
                    <span className="text-faint">
                      {" "}
                      To allow contacts, open this page in the Hearth app on the phone.
                    </span>
                  )}
                </p>
                {w.fix?.kind === "contacts" && app?.requestLineContacts && (
                  <Button tone="outline" onClick={() => app.requestLineContacts?.()}>
                    Allow contacts
                  </Button>
                )}
                {w.fix?.kind === "add" && (
                  <Button
                    tone="outline"
                    onClick={() => {
                      const name = (w.fix as { name: string }).name;
                      window.dispatchEvent(new CustomEvent(ADD_PERSON_EVENT, { detail: name }));
                    }}
                  >
                    Add "{w.fix.name}" to Who can ask
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-1 text-[0.74rem] text-faint">
        Who each message was from and what happened to it. What they said is never shown here. While
        someone's chat is open on this phone, Android shows no notification for it, so those chat
        messages can't be seen: keep the chat closed when testing.
      </p>
    </div>
  );
}

function PhoneSection({ view }: { view: RequestLineView }) {
  const auth = useAuthStatus();
  // On the internet address the phone's key could never be used: say so before, not after.
  const onInternet =
    auth.data?.viaInternet === true || hearthAppAddresses()?.addressKind?.() === "internet";
  const save = useSaveRequestLine();
  const connect = useConnectPhone();
  const disconnect = useDisconnectPhone();
  const app = hearthAppLine();
  const [status, setStatus] = useState(() => appLineStatus(app));
  // The app asks for the text permissions in its own windows: its answer is read again for a
  // while after Use this phone, and whenever this page comes back to the front.
  useEffect(() => {
    if (!app) return;
    const read = () => setStatus(appLineStatus(app));
    const id = window.setInterval(read, 2000);
    document.addEventListener("visibilitychange", read);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", read);
    };
  }, [app]);

  const mode = view.settings.mode;
  return (
    <Section title="The phone" id="request-line-phone">
      <Segmented
        label="Whose phone is it?"
        value={mode}
        onChange={(m) => save.mutate({ mode: m })}
        options={[
          { value: "line", label: "A phone just for requests" },
          { value: "own", label: "My own phone" },
        ]}
      />
      <p className="mt-3 text-[0.84rem] leading-relaxed text-muted" data-testid="request-line-mode">
        {mode === "line"
          ? "A spare Android phone with its own number. People text that number, and every text to it is read as a possible request."
          : "Your everyday phone. Only texts that look like a request (they mention getting, adding or a movie or show) from people on your list ever leave the phone. Everything else stays private on it."}
      </p>

      <Panel className="mt-4 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <Smartphone strokeWidth={1.6} className="h-5 w-5 shrink-0 text-gold" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            {view.phone ? (
              <>
                <p className="text-[0.92rem] text-ink" data-testid="request-line-phone-name">
                  {view.phone.name}
                </p>
                <p className="text-[0.8rem] text-faint">
                  {view.phone.online
                    ? "Connected and listening."
                    : view.phone.lastSeenAt
                      ? `Last heard from ${shortAgo(view.phone.lastSeenAt)} ago. Texts wait until it is back.`
                      : "Waiting to hear from it for the first time."}
                </p>
                <p
                  className={cx(
                    "mt-1 text-[0.8rem] leading-relaxed",
                    readingWords(view.phone.paths).all ? "text-faint" : "text-warn",
                  )}
                  data-testid="request-line-reading"
                >
                  {readingWords(view.phone.paths).text}
                </p>
              </>
            ) : (
              <>
                <p className="text-[0.92rem] text-ink">No phone yet</p>
                <p className="text-[0.8rem] text-faint">
                  Texts reach Hearth through the Hearth app on an Android phone.
                </p>
              </>
            )}
          </div>
          {view.phone && (
            <Button
              tone="outline"
              disabled={disconnect.isPending}
              onClick={() => {
                if (status?.on) app?.requestLineStop();
                disconnect.mutate();
              }}
              data-testid="request-line-disconnect"
            >
              Disconnect
            </Button>
          )}
        </div>

        {view.phone?.saw && (
          <PhoneSawList
            saw={view.phone.saw}
            chat={Boolean(view.phone.paths?.includes("chat"))}
            app={app && status?.on ? app : undefined}
            status={status}
          />
        )}
        {app && status?.on && status.chat === false && app.requestLineChat && (
          <div className="mt-4 border-t border-line pt-4" data-testid="request-line-chat-off">
            <p className="mb-1 text-[0.86rem] text-ink">Chat messages are not being caught yet</p>
            <p className="mb-3 text-[0.82rem] leading-relaxed text-muted">
              Most texts today are chat messages (your messaging app says RCS or Chat). Android
              shows those, picture messages and group chats to other apps only as notifications, so{" "}
              {status.phone} needs one more setting: notification access for Hearth. It looks only
              at your messaging app's notifications. On your own phone, a message from someone not
              on your list, or one that is not a request, never leaves the phone.
            </p>
            <Button tone="primary" onClick={() => app.requestLineChat?.()}>
              Turn on chat messages
            </Button>
            <p className="mt-3 text-[0.78rem] leading-relaxed text-faint">
              If Android says the setting is restricted: the phone's Settings, Apps, Hearth, the
              menu (three dots), Allow restricted settings. On a Samsung phone with no such menu,
              turn Auto Blocker off first (Settings, Security and privacy, Auto Blocker).
            </p>
          </div>
        )}
        {app &&
          status?.on &&
          status.chat &&
          status.contacts === false &&
          app.requestLineContacts && (
            <div className="mt-4 border-t border-line pt-4" data-testid="request-line-contacts-off">
              <p className="mb-3 text-[0.82rem] leading-relaxed text-muted">
                A notification shows a contact's name, not their number. Without your contacts,
                Hearth recognizes only people whose name on your list matches the name in your
                messaging app. Contacts are read on the phone and never leave it.
              </p>
              <Button tone="outline" onClick={() => app.requestLineContacts?.()}>
                Match names from my contacts
              </Button>
            </div>
          )}

        {app && status ? (
          status.supported ? (
            !status.on &&
            (onInternet ? (
              <UseHomeAddress phone={status.phone} />
            ) : (
              <div className="mt-4 border-t border-line pt-4">
                <p className="mb-3 text-[0.84rem] leading-relaxed text-muted">
                  You are in the Hearth app on {status.phone}. Using this phone asks for two
                  permissions: reading incoming texts, and sending the replies. Then it asks about
                  chat messages (RCS), picture messages and group chats, which Android only shows as
                  your messaging app's notifications: one more setting, explained on the phone.
                </p>
                {/* Asked here, at the moment it matters: a spare phone has every text read. */}
                <p className="mb-2 text-[0.84rem] text-ink" id="request-line-which-phone">
                  Before you turn it on: is {status.phone} your own everyday phone?
                </p>
                <div
                  role="radiogroup"
                  aria-labelledby="request-line-which-phone"
                  className="mb-3 grid gap-2 sm:grid-cols-2"
                  data-testid="request-line-which-phone"
                >
                  {(
                    [
                      [
                        "own",
                        "Yes, it's my own phone",
                        "Only texts that look like a request, from people on your list, ever leave it.",
                      ],
                      [
                        "line",
                        "No, it's a spare just for requests",
                        "Every text to its number is read as a possible request.",
                      ],
                    ] as const
                  ).map(([value, label, what]) => (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={mode === value}
                      disabled={save.isPending}
                      onClick={() => mode !== value && save.mutate({ mode: value })}
                      className={cx(
                        "min-h-11 rounded-xl border px-3 py-2 text-left transition-colors",
                        mode === value
                          ? "border-gold bg-gold/10 text-ink"
                          : "border-line text-muted hover:text-ink",
                      )}
                      data-testid={`request-line-which-${value}`}
                    >
                      <span className="block text-[0.86rem]">{label}</span>
                      <span className="mt-0.5 block text-[0.76rem] text-faint">{what}</span>
                    </button>
                  ))}
                </div>
                <Button
                  tone="primary"
                  disabled={connect.isPending || save.isPending}
                  onClick={() =>
                    connect.mutate(status.phone, {
                      // The key goes straight to the app and is not kept by this page.
                      onSuccess: ({ key }) => app.requestLineStart(key),
                    })
                  }
                  data-testid="request-line-use-this-phone"
                >
                  <Swap at={connect.isPending ? "b" : "a"}>
                    {connect.isPending
                      ? "Connecting"
                      : mode === "own"
                        ? "Use this phone, my own"
                        : "Use this phone, a spare"}
                  </Swap>
                </Button>
                {connect.error && (
                  <p role="alert" className="mt-2 text-[0.8rem] text-bad">
                    {connect.error.message}
                  </p>
                )}
                <p className="mt-3 text-[0.78rem] leading-relaxed text-faint">
                  If Android says the setting is restricted (newer versions can, for an app
                  installed outside the Play Store): open the phone's Settings, Apps, Hearth, the
                  menu (three dots) at the top, Allow restricted settings. Then press Use this phone
                  again. On a Samsung phone, if that menu is not there, Auto Blocker is hiding it:
                  open Settings, Security and privacy, Auto Blocker, turn it off, allow the
                  restricted setting, and turn Auto Blocker back on afterwards if you like.
                </p>
              </div>
            ))
          ) : (
            <p className="mt-4 border-t border-line pt-4 text-[0.84rem] text-muted">
              This device cannot send or receive texts, so it cannot be the Request line. Use an
              Android phone with a SIM.
            </p>
          )
        ) : inOlderHearthApp() ? (
          <p
            className="mt-4 border-t border-line pt-4 text-[0.84rem] leading-relaxed text-muted"
            data-testid="request-line-old-app"
          >
            This Hearth app is from before the Request line. Install the newest Hearth app on this
            phone, then come back to this page and press Use this phone.
          </p>
        ) : (
          !view.phone && (
            <ol className="mt-4 list-decimal space-y-1.5 border-t border-line pt-4 pl-5 text-[0.84rem] leading-relaxed text-muted">
              <li>
                Install the Hearth app on the Android phone (
                <Link to="/settings#devices" className="text-gold underline underline-offset-2">
                  PCs and devices
                </Link>{" "}
                has the QR code that signs it in).
              </li>
              <li>In the app, open Settings, then Request line.</li>
              <li>Press Use this phone, and allow the two text permissions it asks for.</li>
            </ol>
          )
        )}
      </Panel>
    </Section>
  );
}

/* ---------- people ---------- */

function PeopleSection({ view }: { view: RequestLineView }) {
  const add = useAddTextPerson();
  const remove = useRemoveTextPerson();
  const watch = useTextPersonWatch();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [vaultPersonId, setVaultPersonId] = useState<string>();
  const [problem, setProblem] = useState<{ field: "name" | "phone"; text: string }>();
  const [shake, setShake] = useState(0);
  const ids = useId();

  // "Add 'Mom' to Who can ask" from the phone's list: the name is filled in, the number is next.
  useEffect(() => {
    const prefill = (e: Event) => {
      const n = (e as CustomEvent<unknown>).detail;
      if (typeof n !== "string" || !n) return;
      setName(n.slice(0, 60));
      setVaultPersonId(undefined);
      setProblem(undefined);
      const field = document.getElementById(`${ids}-phone`);
      field?.scrollIntoView({ block: "center", behavior: "smooth" });
      field?.focus({ preventScroll: true });
    };
    window.addEventListener(ADD_PERSON_EVENT, prefill);
    return () => window.removeEventListener(ADD_PERSON_EVENT, prefill);
  }, [ids]);

  const submit = () => {
    const bad: typeof problem = !name.trim()
      ? { field: "name", text: "Give them a name." }
      : !isPersonNumber(phone)
        ? { field: "phone", text: "That doesn't look like a mobile number. Use the full number." }
        : undefined;
    if (bad) {
      setProblem(bad);
      setShake((n) => n + 1);
      return;
    }
    add.mutate(
      { name: name.trim(), phone, ...(vaultPersonId ? { vaultPersonId } : {}) },
      {
        onSuccess: () => {
          setName("");
          setPhone("");
          setVaultPersonId(undefined);
          setProblem(undefined);
        },
      },
    );
  };

  return (
    <Section title="Who can ask" id="request-line-people">
      <p className="mb-4 text-[0.84rem] leading-relaxed text-muted">
        Only these people's texts are read. Anyone else is ignored, and shows up once as an unknown
        number for you to allow or block.
      </p>
      {view.people.length ? (
        <ul className="divide-y divide-line rounded-xl border border-line bg-panel">
          {view.people.map((p) => (
            <li
              key={p.id}
              className="flex min-h-14 items-center gap-3 px-4 py-2"
              data-testid="text-person"
            >
              <div className="min-w-0 flex-1">
                <p className="text-[0.92rem] text-ink">{p.name}</p>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <p className="text-[0.8rem] text-faint tabular">
                    {showPhone(p.phone)}
                    {p.lastTextAt ? ` · last texted ${shortAgo(p.lastTextAt)} ago` : ""}
                  </p>
                  {/* What they watch on (owner 12-27): their texts link only that. */}
                  {view.watchChoices.length > 0 && (
                    <select
                      aria-label={`What ${p.name} watches on`}
                      value={p.watchOn ?? ""}
                      disabled={watch.isPending}
                      onChange={(e) => watch.mutate({ id: p.id, watchOn: e.target.value })}
                      className="min-h-9 rounded-lg border border-line bg-panel px-2 text-[0.8rem] text-ink"
                      data-testid="text-person-watch"
                    >
                      <option value="">Watches on: any</option>
                      {view.watchChoices.map((c) => (
                        <option key={c.id} value={c.id}>
                          Watches on: {c.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => remove.mutate(p.id)}
                disabled={remove.isPending}
                aria-label={`Remove ${p.name}`}
                className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-muted transition-colors hover:text-bad focus-visible:text-bad"
              >
                <Trash2 strokeWidth={1.6} className="h-4 w-4" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-xl border border-dashed border-line px-4 py-5 text-[0.86rem] text-faint">
          Nobody yet. Add the people who text you for movies and shows.
        </p>
      )}

      <div className="mt-4 rounded-xl border border-line bg-panel p-4">
        {view.suggestions.length > 0 && (
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className="text-[0.8rem] text-faint">From Shared Vault:</span>
            {view.suggestions.slice(0, 8).map((s) => (
              <button
                key={s.vaultPersonId}
                type="button"
                onClick={() => {
                  setName(s.name);
                  setVaultPersonId(s.vaultPersonId);
                  document.getElementById(`${ids}-phone`)?.focus();
                }}
                className={cx(
                  "min-h-9 rounded-full border px-3 text-[0.8rem] transition-colors",
                  vaultPersonId === s.vaultPersonId
                    ? "border-gold/60 bg-gold/10 text-gold"
                    : "border-line text-muted hover:border-line-strong hover:text-ink",
                )}
              >
                {s.name}
              </button>
            ))}
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <div>
            <label htmlFor={`${ids}-name`} className="mb-1 block text-[0.78rem] text-muted">
              Name
            </label>
            <input
              key={problem?.field === "name" ? `n${shake}` : "n"}
              id={`${ids}-name`}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setVaultPersonId(undefined);
                setProblem(undefined);
              }}
              maxLength={60}
              placeholder="Mary"
              aria-invalid={problem?.field === "name"}
              className={cx(input, problem?.field === "name" && "tr-shake border-bad")}
              data-testid="text-person-name"
            />
          </div>
          <div>
            <label htmlFor={`${ids}-phone`} className="mb-1 block text-[0.78rem] text-muted">
              Mobile number
            </label>
            <input
              key={problem?.field === "phone" ? `p${shake}` : "p"}
              id={`${ids}-phone`}
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value);
                setProblem(undefined);
              }}
              onKeyDown={(e) => e.key === "Enter" && submit()}
              inputMode="tel"
              autoComplete="off"
              maxLength={30}
              placeholder="555 010 2233"
              aria-invalid={problem?.field === "phone"}
              className={cx(input, problem?.field === "phone" && "tr-shake border-bad")}
              data-testid="text-person-phone"
            />
          </div>
          <Button
            tone="outline"
            disabled={add.isPending}
            onClick={submit}
            data-testid="text-person-add"
          >
            <Swap at={add.isPending ? "b" : "a"}>{add.isPending ? "Adding" : "Add"}</Swap>
          </Button>
        </div>
        <p role="alert" className="mt-2 min-h-4 text-[0.78rem] text-bad">
          {problem?.text ?? add.error?.message ?? ""}
        </p>
      </div>
    </Section>
  );
}

/* ---------- replies ---------- */

/** Made-up links, so the preview reads like the real text. */
const SAMPLE_LINKS = {
  trailer: "https://www.youtube.com/watch?v=...",
  watch: [{ app: "Plex", url: "https://app.plex.tv/..." }],
};

/**
 * One reply as the person will get it, from the words being typed. The approval promises a text
 * when it lands only while that text is on; the arrival text gets its links added.
 */
export function replyPreview(
  key: keyof TextRequestWording,
  typed: string,
  o: { server: string; tellWhenReady: boolean },
): string {
  const words = typed.trim() || TEXT_REQUEST_WORDING[key];
  const template =
    key === "approved" && !o.tellWhenReady && words === TEXT_REQUEST_WORDING.approved
      ? TEXT_REQUEST_APPROVED_QUIET
      : words;
  const text = fillWording(template, {
    title: "Tracker (2024), season 3",
    name: "Mary",
    server: o.server,
  });
  // The two texts about a title that is in the library get the links added.
  return key === "ready" || key === "available" ? arrivalText(text, SAMPLE_LINKS) : text;
}

/** The arrival picture as it will look with what is being typed, drawn by Hearth. */
function ArrivalPicture({ src, alt }: { src: string; alt: string }) {
  // Drawn again a moment after typing stops, not on every key.
  const [shown, setShown] = useState(src);
  useEffect(() => {
    const id = window.setTimeout(() => setShown(src), 450);
    return () => window.clearTimeout(id);
  }, [src]);
  const [state, setState] = useState<{ for: string; is: "ready" | "none" }>();
  const is = state?.for === shown ? state.is : "loading";
  if (is === "none")
    return (
      <p className="mt-2 text-[0.78rem] text-faint">
        Pictures cannot be drawn on this machine, so the text goes on its own.
      </p>
    );
  return (
    <div
      className={cx(
        "relative mt-2 aspect-[2/1] w-full max-w-md overflow-hidden rounded-lg border border-line bg-raised",
        is === "loading" && "shimmer",
      )}
      data-testid="arrival-picture"
    >
      <img
        key={shown}
        src={shown}
        alt={alt}
        data-loaded={is === "ready"}
        onLoad={() => setState({ for: shown, is: "ready" })}
        onError={() => setState({ for: shown, is: "none" })}
        className="tr-poster h-full w-full object-cover"
      />
    </div>
  );
}

function RepliesSection({ view }: { view: RequestLineView }) {
  const save = useSaveRequestLine();
  const s = view.settings;
  const [wording, setWording] = useState<TextRequestWording>(s.wording);
  const [server, setServer] = useState(s.serverName);
  const dirty =
    server.trim() !== s.serverName ||
    (Object.keys(wording) as (keyof TextRequestWording)[]).some((k) => wording[k] !== s.wording[k]);
  // {server} as it will read: the name being typed, else the media server's own name.
  const serverShown = server.trim() || view.serverDetected.name;
  const textKeys = (Object.keys(TEXT_REQUEST_WORDING) as (keyof TextRequestWording)[]).filter(
    (k) => !TEXT_REQUEST_PICTURE_WORDING.includes(k),
  );
  const onPicture = (k: keyof TextRequestWording) =>
    fillWording(wording[k].trim() || TEXT_REQUEST_WORDING[k], {
      title: "Tracker (2024), season 3",
      name: "Mary",
      server: serverShown,
    });
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!saved) return;
    const id = window.setTimeout(() => setSaved(false), 1800);
    return () => window.clearTimeout(id);
  }, [saved]);
  const toggle = (patch: SettingsPatch) => save.mutate(patch);
  const ids = useId();

  return (
    <Section title="What Ember texts back" id="request-line-replies">
      <div className="divide-y divide-line">
        <Row
          label="Ask one question when it's unclear"
          hint={
            'If a title could be two things, Ember asks once: "Tracker, the 2024 show, season 3?" Off: it takes its best guess and you decide.'
          }
        >
          <Switch
            label="Ask one question when it's unclear"
            checked={s.askQuestions}
            onChange={(v) => toggle({ askQuestions: v })}
          />
        </Row>
        <Row
          label="Check the title with them first"
          hint={
            'Ember works out which title they mean and asks: "Do you mean Harry Potter, the 2026 show? Reply yes or no." Only a yes goes on. Off: a title Ember is sure of goes straight on.'
          }
        >
          <Switch
            label="Check the title with them first"
            checked={s.confirmTitle}
            onChange={(v) => toggle({ confirmTitle: v })}
          />
        </Row>
        <Row
          label="Answer what you already have"
          hint="When a title is already in your library or already requested, Ember says so right away. Off: it waits for you."
        >
          <Switch
            label="Answer what you already have"
            checked={s.answerHave}
            onChange={(v) => toggle({ answerHave: v })}
          />
        </Row>
        <Row
          label="Text them when you decline"
          hint="A short, polite no. Off: a decline is silent."
        >
          <Switch
            label="Text them when you decline"
            checked={s.declineReply}
            onChange={(v) => toggle({ declineReply: v })}
          />
        </Row>
        <Row
          label="Text them when it arrives"
          hint="One more text when the title is in your library and ready to watch."
        >
          <Switch
            label="Text them when it arrives"
            checked={s.tellWhenReady}
            onChange={(v) => toggle({ tellWhenReady: v })}
          />
        </Row>
        <Row
          label="Send a picture with it"
          hint="The arrival text, and the answer that a title is already in your library, go as picture messages with the title's banner, like the Discord notice. If the phone cannot send a picture, the words and links go on their own."
        >
          <Switch
            label="Send a picture with it"
            checked={s.readyPicture}
            onChange={(v) => toggle({ readyPicture: v })}
          />
        </Row>
      </div>

      <h3 className="mb-1 mt-6 text-[0.95rem] text-ink">What you call your media server</h3>
      <p className="mb-2 text-[0.8rem] leading-relaxed text-faint">
        The name your people know it by. It fills in {"{server}"} in the texts and on the picture.
      </p>
      <label htmlFor={`${ids}-server`} className="sr-only">
        What you call your media server
      </label>
      <input
        id={`${ids}-server`}
        value={server}
        onChange={(e) => setServer(e.target.value)}
        maxLength={40}
        placeholder={view.serverDetected.name}
        aria-describedby={`${ids}-server-hint`}
        className={cx(input, "sm:max-w-xs")}
        data-testid="server-name"
      />
      <p
        id={`${ids}-server-hint`}
        className="mt-1.5 text-[0.78rem] leading-relaxed text-faint"
        data-testid="server-name-hint"
      >
        <Swap at={server.trim() ? "typed" : "detected"}>
          {server.trim()
            ? `Using the name you typed. Clear it to go back to ${view.serverDetected.name}.`
            : serverNameHint(view.serverDetected)}
        </Swap>
      </p>

      <h3 className="mb-1 mt-6 text-[0.95rem] text-ink">The words</h3>
      <p className="mb-4 text-[0.8rem] leading-relaxed text-faint">
        Write them your way. {"{title}"}, {"{name}"} and {"{server}"} are filled in for each text.
        Emptying one puts Hearth's own words back.
      </p>
      <div className="space-y-4">
        {textKeys.map((k) => (
          <div key={k}>
            <label htmlFor={`${ids}-${k}`} className="mb-1 block text-[0.8rem] text-muted">
              {TEXT_REQUEST_WORDING_NAMES[k]}
            </label>
            <textarea
              id={`${ids}-${k}`}
              value={wording[k]}
              onChange={(e) => setWording({ ...wording, [k]: e.target.value })}
              rows={2}
              maxLength={240}
              className={cx(input, "py-2 leading-relaxed")}
              data-testid={`wording-${k}`}
            />
            <p
              className="mt-1 whitespace-pre-line break-words text-[0.78rem] text-faint"
              data-testid={`preview-${k}`}
            >
              They get: “
              {replyPreview(k, wording[k], { server: serverShown, tellWhenReady: s.tellWhenReady })}
              ”
            </p>
            {(k === "ready" || k === "available") && (
              <p className="mt-1 text-[0.78rem] text-faint">
                The trailer and the watch link are added for you, each only when there is a real
                link to give.
              </p>
            )}
          </div>
        ))}
      </div>

      {s.readyPicture && (
        <>
          <h3 className="mb-1 mt-6 text-[0.95rem] text-ink">The pictures</h3>
          <p className="mb-3 text-[0.8rem] leading-relaxed text-faint">
            What goes with the arrival text, and with the answer that a title is already in your
            library: the title on its own artwork, with two lines you can rewrite. This is how each
            looks with a made-up title.
          </p>
          <div className="grid gap-6 lg:grid-cols-2">
            {(Object.keys(TEXT_REQUEST_PICTURES) as TextRequestPicture[]).map((kind) => {
              const lines = TEXT_REQUEST_PICTURES[kind];
              return (
                <div key={kind} data-testid={`picture-${kind}`}>
                  <p className="mb-2 text-[0.84rem] text-ink">
                    {kind === "ready" ? "When it arrives" : "Already in your library"}
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {[lines.top, lines.label].map((k) => (
                      <div key={k}>
                        <label
                          htmlFor={`${ids}-${k}`}
                          className="mb-1 block text-[0.8rem] text-muted"
                        >
                          {TEXT_REQUEST_WORDING_NAMES[k]}
                        </label>
                        <input
                          id={`${ids}-${k}`}
                          value={wording[k]}
                          onChange={(e) => setWording({ ...wording, [k]: e.target.value })}
                          maxLength={60}
                          className={input}
                          data-testid={`wording-${k}`}
                        />
                      </div>
                    ))}
                  </div>
                  <ArrivalPicture
                    src={arrivalPreview({
                      name: server,
                      top: wording[lines.top],
                      label: wording[lines.label],
                      kind,
                    })}
                    alt={`The picture they get: ${onPicture(lines.top)}, the title, and ${onPicture(lines.label)}.`}
                  />
                </div>
              );
            })}
          </div>
        </>
      )}
      <div className="mt-4 flex items-center justify-end gap-3" aria-live="polite">
        {save.error && (
          <p role="alert" className="mr-auto text-[0.8rem] text-bad">
            {save.error.message}
          </p>
        )}
        <Button
          tone="primary"
          disabled={!dirty || save.isPending}
          onClick={() =>
            save.mutate({ wording, serverName: server.trim() }, { onSuccess: () => setSaved(true) })
          }
          data-testid="wording-save"
        >
          <Swap at={save.isPending ? "saving" : saved ? "saved" : "save"}>
            {save.isPending ? "Saving" : saved ? "Saved" : "Save the words"}
          </Swap>
        </Button>
      </div>
    </Section>
  );
}

/* ---------- approving from a message ---------- */

function ElsewhereSection({ view }: { view: RequestLineView }) {
  const save = useSaveRequestLine();
  const discord = useDiscordLink();
  const s = view.settings;
  const [owner, setOwner] = useState(s.ownerPhone);
  const [ownerError, setOwnerError] = useState("");
  const [shake, setShake] = useState(0);
  const ids = useId();
  const saveOwner = () => {
    if (owner.trim() && !isPersonNumber(owner)) {
      setOwnerError("That doesn't look like a mobile number.");
      setShake((n) => n + 1);
      return;
    }
    save.mutate({ ownerPhone: owner.trim() });
  };
  const d = view.discord;
  return (
    <Section title="Approve from a message" id="request-line-elsewhere">
      <p className="mb-2 text-[0.84rem] leading-relaxed text-muted">
        Every request also goes where “Needs your attention” goes (
        <Link to="/notifications" className="text-gold underline underline-offset-2">
          Notifications
        </Link>
        ). You can always approve in Hearth. These two let you answer without opening it.
      </p>
      <div className="divide-y divide-line">
        <div className="py-4">
          <p className="text-[0.95rem] text-ink">Discord buttons</p>
          {d.approver ? (
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <p
                className="min-w-0 flex-1 text-[0.84rem] text-muted"
                data-testid="discord-approver"
              >
                Approve and Decline buttons come with each request. Only {d.approver.name} can press
                them.
              </p>
              <Button
                tone="outline"
                disabled={discord.isPending}
                onClick={() => discord.mutate({ step: "unlink" })}
              >
                Unlink
              </Button>
            </div>
          ) : !d.available ? (
            <p className="mt-1 text-[0.84rem] leading-relaxed text-faint">
              Needs the Hearth bot or your own Discord bot as a destination for “Needs your
              attention”. A plain Discord webhook cannot carry buttons.
            </p>
          ) : d.claim ? (
            <div className="mt-2 rounded-xl border border-gold/30 bg-gold/5 p-3">
              <p className="text-[0.86rem] text-ink" data-testid="discord-claim">
                {d.claim.name} pressed the button. Is that you?
              </p>
              <p className="mt-0.5 text-[0.8rem] text-faint">
                Only say yes if that is your own Discord account: it will be able to approve
                requests.
              </p>
              <div className="mt-3 flex flex-wrap justify-end gap-2">
                <Button
                  tone="outline"
                  disabled={discord.isPending}
                  onClick={() => discord.mutate({ step: "unlink" })}
                >
                  No, that isn't me
                </Button>
                <Button
                  tone="primary"
                  disabled={discord.isPending}
                  onClick={() => discord.mutate({ step: "confirm", userId: d.claim!.id })}
                  data-testid="discord-confirm"
                >
                  Yes, that's me
                </Button>
              </div>
            </div>
          ) : (
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <p className="min-w-0 flex-1 text-[0.84rem] leading-relaxed text-muted">
                Link your Discord account first, so nobody else in the channel can approve. Hearth
                posts a “This is me” button; press it there, then confirm here.
              </p>
              <Button
                tone="outline"
                disabled={discord.isPending}
                onClick={() => discord.mutate({ step: "send" })}
                data-testid="discord-link"
              >
                <Swap at={discord.isPending ? "b" : discord.isSuccess ? "c" : "a"}>
                  {discord.isPending
                    ? "Sending"
                    : discord.isSuccess
                      ? "Sent. Press it in Discord"
                      : "Send the button"}
                </Swap>
              </Button>
            </div>
          )}
          {discord.error && (
            <p role="alert" className="mt-2 text-[0.8rem] text-bad">
              {discord.error.message}
            </p>
          )}
        </div>

        <div className="py-4">
          <p className="text-[0.95rem] text-ink">Reply YES by text</p>
          {s.mode === "own" ? (
            <p className="mt-1 text-[0.84rem] leading-relaxed text-faint">
              Only with a phone just for requests: on your own phone there is no separate number to
              reply to.
            </p>
          ) : (
            <>
              <p className="mt-1 text-[0.84rem] leading-relaxed text-muted">
                The Request line texts you each request, and YES or NO from your own number answers
                the newest one. You get a text back saying what was approved.
              </p>
              <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
                <div>
                  <label htmlFor={`${ids}-owner`} className="mb-1 block text-[0.78rem] text-muted">
                    Your own mobile number
                  </label>
                  <input
                    key={shake}
                    id={`${ids}-owner`}
                    value={owner}
                    onChange={(e) => {
                      setOwner(e.target.value);
                      setOwnerError("");
                    }}
                    onKeyDown={(e) => e.key === "Enter" && saveOwner()}
                    inputMode="tel"
                    autoComplete="off"
                    maxLength={30}
                    placeholder="555 010 0001"
                    aria-invalid={Boolean(ownerError)}
                    className={cx(input, ownerError && "tr-shake border-bad")}
                    data-testid="owner-phone"
                  />
                </div>
                <Button
                  tone="outline"
                  disabled={save.isPending || owner.trim() === s.ownerPhone}
                  onClick={saveOwner}
                >
                  Save number
                </Button>
              </div>
              <p role="alert" className="mt-1 min-h-4 text-[0.78rem] text-bad">
                {ownerError}
              </p>
              <Row
                label="Let me approve by text"
                hint="Off unless you turn it on. A text's sender can be faked by someone determined, so this is a convenience, not a lock: the worst that can happen is that one request from someone on your list gets approved."
              >
                <Switch
                  label="Let me approve by text"
                  checked={s.approveByText}
                  onChange={(v) => {
                    if (v && !s.ownerPhone) {
                      setOwnerError("Save your own number first.");
                      setShake((n) => n + 1);
                      return;
                    }
                    save.mutate({ approveByText: v });
                  }}
                />
              </Row>
            </>
          )}
        </div>
      </div>
    </Section>
  );
}

/* ---------- test mode ---------- */

function TestSection({ view }: { view: RequestLineView }) {
  const test = useTestText();
  const [from, setFrom] = useState(view.people[0]?.phone ?? "");
  const [other, setOther] = useState("");
  const [body, setBody] = useState("Can you get the new season of Tracker?");
  const [problem, setProblem] = useState("");
  const [shake, setShake] = useState(0);
  const ids = useId();
  const number = from === "other" || !view.people.length ? other : from;
  const send = () => {
    if (!isPersonNumber(number)) {
      setProblem("Choose who it is from, or type a full mobile number.");
      setShake((n) => n + 1);
      return;
    }
    if (!body.trim()) {
      setProblem("Type the text to try.");
      setShake((n) => n + 1);
      return;
    }
    setProblem("");
    test.mutate({ from: number, body: body.trim() });
  };
  const replies = test.data
    ? test.data.view.log.filter(
        (m) =>
          m.direction === "out" &&
          m.status === "test" &&
          m.requestId === test.data.result.requestId,
      )
    : [];
  return (
    <Section title="Try it" id="request-line-test">
      <p className="mb-4 text-[0.84rem] leading-relaxed text-muted">
        Pretend a text just arrived and see what Ember makes of it. No text is ever sent for a test:
        what Ember would have texted back is only shown here.
      </p>
      <div className="rounded-xl border border-line bg-panel p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${ids}-from`} className="mb-1 block text-[0.78rem] text-muted">
              From
            </label>
            {view.people.length ? (
              <select
                id={`${ids}-from`}
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                className={input}
                data-testid="test-from"
              >
                {view.people.map((p) => (
                  <option key={p.id} value={p.phone}>
                    {p.name}
                  </option>
                ))}
                <option value="other">Another number</option>
              </select>
            ) : null}
            {(from === "other" || !view.people.length) && (
              <input
                id={view.people.length ? undefined : `${ids}-from`}
                aria-label="The number it is from"
                value={other}
                onChange={(e) => setOther(e.target.value)}
                inputMode="tel"
                maxLength={30}
                placeholder="555 010 9999"
                className={cx(input, view.people.length > 0 && "mt-2")}
                data-testid="test-number"
              />
            )}
          </div>
          <div>
            <label htmlFor={`${ids}-body`} className="mb-1 block text-[0.78rem] text-muted">
              The text
            </label>
            <textarea
              key={shake}
              id={`${ids}-body`}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={2}
              maxLength={500}
              className={cx(input, "py-2 leading-relaxed", problem && "tr-shake border-bad")}
              data-testid="test-body"
            />
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-end gap-3">
          <p role="alert" className="mr-auto min-h-4 text-[0.8rem] text-bad">
            {problem || test.error?.message || ""}
          </p>
          <Button tone="primary" disabled={test.isPending} onClick={send} data-testid="test-send">
            <Swap at={test.isPending ? "b" : "a"}>
              {test.isPending ? "Reading" : "Send a test text"}
            </Swap>
          </Button>
        </div>
        <div aria-live="polite" className="min-h-6">
          {test.isPending && (
            <p className="tr-shimmer mt-3 inline-block text-[0.88rem]" data-testid="test-reading">
              Ember is reading it
            </p>
          )}
          {test.data && !test.isPending && (
            <div className="fade-in mt-3 border-t border-line pt-3" data-testid="test-result">
              <p className="text-[0.88rem] text-ink">{testOutcome(test.data.result.outcome)}</p>
              {replies.map((m) => (
                <p key={m.id} className="mt-2 text-[0.84rem] text-muted">
                  Ember would text back: “{m.body}”
                </p>
              ))}
            </div>
          )}
        </div>
      </div>
    </Section>
  );
}

/* ---------- history ---------- */

function History({ view }: { view: RequestLineView }) {
  const check = useCheckArrivals();
  const past = view.requests.filter(
    (r) => !TEXT_REQUEST_WAITING.includes(r.state) || (r.state === "have" && r.told),
  );
  return (
    <>
      <Section title="Requests" id="request-line-requests" collapsible="request-line-requests">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 text-[0.8rem] leading-relaxed text-faint">
            Hearth looks every two minutes for requested titles that have landed.
          </p>
          <Button
            tone="outline"
            disabled={check.isPending}
            onClick={() => check.mutate()}
            data-testid="check-arrivals"
          >
            <Swap at={check.isPending ? "b" : check.isSuccess ? "c" : "a"}>
              {check.isPending ? "Checking" : check.isSuccess ? "Checked" : "Check now"}
            </Swap>
          </Button>
        </div>
        {past.length ? (
          <ul className="divide-y divide-line rounded-xl border border-line bg-panel">
            {past.slice(0, 30).map((r) => (
              <li
                key={r.id}
                className="px-4 py-3"
                data-testid="text-request-row"
                data-state={r.state}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <p className="min-w-0 flex-1 text-[0.9rem] text-ink">
                    {r.from}
                    {r.title ? `: ${textRequestTitle(r.title, r.seasons)}` : ""}
                  </p>
                  {r.test && <Tag>Test</Tag>}
                  <Tag
                    tone={
                      r.state === "failed" || r.state === "expired"
                        ? "warn"
                        : r.state === "requested" || r.state === "ready" || r.state === "approved"
                          ? "gold"
                          : "neutral"
                    }
                  >
                    {STATE_WORDS[r.state]}
                  </Tag>
                </div>
                <p className="mt-0.5 line-clamp-2 text-[0.8rem] text-faint">
                  “{r.text}” · {shortAgo(r.at)} ago
                  {r.decidedVia && r.decidedVia !== "hearth"
                    ? ` · decided ${r.decidedVia === "text" ? "by text" : "in Discord"}`
                    : ""}
                </p>
                {r.question && r.state === "asking" && (
                  <p className="mt-0.5 text-[0.8rem] text-muted">Ember asked: “{r.question}”</p>
                )}
                {r.note && <p className="mt-0.5 text-[0.8rem] text-muted">{r.note}</p>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[0.86rem] text-faint">Nothing yet. Requests show here once decided.</p>
        )}
      </Section>
      <Section title="Every text" id="request-line-log" collapsible="request-line-log">
        <p className="mb-3 text-[0.8rem] leading-relaxed text-faint">
          Everything the Request line read or sent. A text that was not a request is counted without
          its words: Hearth does not keep those.
        </p>
        {view.log.length ? (
          <ul className="divide-y divide-line rounded-xl border border-line bg-panel">
            {view.log.map((m) => (
              <li
                key={m.id}
                className="flex items-start gap-3 px-4 py-2.5"
                data-testid="text-log-row"
              >
                {m.direction === "in" ? (
                  <ArrowDownLeft
                    strokeWidth={1.7}
                    className="mt-0.5 h-4 w-4 shrink-0 text-muted"
                    aria-label="Received"
                  />
                ) : (
                  <ArrowUpRight
                    strokeWidth={1.7}
                    className="mt-0.5 h-4 w-4 shrink-0 text-gold"
                    aria-label="Sent by Hearth"
                  />
                )}
                <div className="min-w-0 flex-1">
                  {m.picture && (
                    <img
                      src={textPicture(m.id)}
                      alt="The picture sent with this text: the title's banner."
                      loading="lazy"
                      className="mb-1.5 aspect-[2/1] w-full max-w-xs rounded-md border border-line object-cover"
                      data-testid="text-log-picture"
                    />
                  )}
                  <p className="whitespace-pre-line break-words text-[0.84rem] text-ink">
                    {m.body ? `“${m.body}”` : <span className="text-faint">A text</span>}
                  </p>
                  <p className="text-[0.76rem] text-faint">
                    {m.direction === "in" ? "From" : "To"} {m.name ?? showPhone(m.phone)} ·{" "}
                    {shortAgo(m.at)} ago · {LOG_WORDS[m.status]}
                    {m.error ? `: ${m.error}` : ""}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[0.86rem] text-faint">No texts yet.</p>
        )}
      </Section>
    </>
  );
}

/* ---------- the page ---------- */

/**
 * What waits on the owner, always open (it never folds like the page's other sections). When a
 * new one arrives while the page is open (a test text, or a real one), the page moves to it, so
 * "the approval is waiting" never points at something out of sight.
 */
function WaitingForYou({ waiting }: { waiting: TextRequest[] }) {
  const ids = waiting.map((r) => r.id).join(" ");
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    const now = new Set(ids ? ids.split(" ") : []);
    const before = seen.current;
    seen.current = now;
    // The first look: nothing arrived while the owner was watching.
    if (!before || ![...now].some((id) => !before.has(id))) return;
    const el = document.getElementById("request-line-waiting");
    if (!el) return;
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
  }, [ids]);
  if (!waiting.length) return null;
  return (
    <Section title="Waiting for you" id="request-line-waiting" alwaysOpen>
      <ul className="space-y-2" data-testid="request-line-waiting-list">
        {waiting.map((r) => (
          <TextRequestCard key={r.id} request={r} />
        ))}
      </ul>
    </Section>
  );
}

export function RequestLine() {
  const { data: view, isPending, error, refetch } = useRequestLine();
  const save = useSaveRequestLine();
  if (isPending)
    return (
      <div aria-busy="true" aria-label="Loading the Request line" className="space-y-3">
        <Skeleton className="h-24" />
        <Skeleton className="h-16" />
        <Skeleton className="h-40" />
      </div>
    );
  if (error || !view)
    return (
      <Panel className="p-5">
        <p className="text-[0.9rem] text-bad">
          {error?.message ?? "Could not load the Request line."}
        </p>
        <Button tone="outline" className="mt-3" onClick={() => void refetch()}>
          Try again
        </Button>
      </Panel>
    );
  const s = view.settings;
  const waiting: TextRequest[] = view.requests.filter(
    (r) => TEXT_REQUEST_WAITING.includes(r.state) && !(r.state === "have" && r.told),
  );
  return (
    <div data-testid="request-line">
      <Section title="Request line" id="request-line">
        <p className="max-w-2xl text-[0.92rem] leading-relaxed text-muted">
          Friends and family text “can you get this movie?” like they always have. Ember catches the
          ask, finds the real title, and you get one approval. Approve, and{" "}
          {view.requestApp?.name ?? "your request app"} takes it from there. Nothing is ever
          requested without your approval.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-4 rounded-xl border border-line bg-panel px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-[0.95rem] text-ink">Request line</p>
            <p
              className="text-[0.8rem] text-faint"
              data-testid="request-line-state"
              aria-live="polite"
            >
              {s.enabled
                ? "On. Texts from the phone are read."
                : "Off. Texts are not read, and nothing is sent."}
            </p>
          </div>
          <Switch
            label="Request line"
            checked={s.enabled}
            onChange={(v) => save.mutate({ enabled: v })}
          />
        </div>
        <ul className="mt-4 space-y-1.5" data-testid="request-line-ready">
          <Ready ok={Boolean(view.requestApp)}>
            {view.requestApp
              ? `Requests go through ${view.requestApp.name}.`
              : "No request app is connected yet. Connect Seerr, Overseerr or Jellyseerr first."}
          </Ready>
          <Ready ok={Boolean(view.phone?.online)}>
            {view.phone
              ? view.phone.online
                ? `${view.phone.name} is connected.`
                : `${view.phone.name} is not answering right now.`
              : "No phone is connected yet (see The phone, below)."}
          </Ready>
          <Ready ok={view.people.length > 0}>
            {view.people.length
              ? `${view.people.length} ${view.people.length === 1 ? "person" : "people"} can ask.`
              : "Nobody is on the list yet (see Who can ask, below)."}
          </Ready>
          <Ready ok={view.ai}>
            {view.ai
              ? "Ember's AI reads the texts the plain rules cannot."
              : "No AI is connected, so only plain asks like “can you get Dune” are caught. That still works."}
          </Ready>
        </ul>
      </Section>

      <WaitingForYou waiting={waiting} />

      <PhoneSection view={view} />
      <PeopleSection view={view} />
      <TestSection view={view} />
      <RepliesSection key={JSON.stringify([s.wording, s.serverName])} view={view} />
      <ElsewhereSection key={s.ownerPhone} view={view} />
      <History view={view} />
    </div>
  );
}
