import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { APP_OTHER_CATEGORY, type Workspace } from "@dragon-control/core";
import { api, useSetRouteChannels } from "../../data/api";
import {
  APP_NOTICES_EVENT,
  appNoticesStatus,
  hearthAppNotices,
  inAppWithoutNotices,
  useAppNotices,
  type AppNoticesStatus,
} from "../../data/appNotices";
import { Button, Section, Switch, cx } from "../ui";

/**
 * Notifications on this phone, in the Hearth app (owner 12-28: "In the app settings in
 * notifications category... a bunch of options for notifications that you can toggle on or
 * off"). Shown only inside the app. One switch turns them on for this phone: Android asks for
 * its permission first, with why, and only then does Hearth make the phone's key. Under it, a
 * switch per kind of message. Each kind is also a notification category of its own in Android's
 * settings, where its sound can be changed.
 */

/** Reads the app's own status, again whenever the app says something changed or the page returns. */
function useAppStatus() {
  const app = hearthAppNotices();
  const [status, setStatus] = useState<AppNoticesStatus | undefined>(() => appNoticesStatus(app));
  const read = useCallback(() => {
    const next = appNoticesStatus(hearthAppNotices());
    setStatus(next);
    return next;
  }, []);
  useEffect(() => {
    if (!app) return;
    const again = () => void read();
    window.addEventListener(APP_NOTICES_EVENT, again);
    // Back from Android's own settings: a category may have been switched there.
    document.addEventListener("visibilitychange", again);
    window.addEventListener("focus", again);
    return () => {
      window.removeEventListener(APP_NOTICES_EVENT, again);
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("focus", again);
    };
  }, [app, read]);
  return { app, status, read };
}

export function ThisPhone({ ws }: { ws: Workspace }) {
  const qc = useQueryClient();
  const { app, status, read } = useAppStatus();
  const view = useAppNotices(Boolean(app));
  const setRoute = useSetRouteChannels();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // Turn on was pressed and Android is asking: the answer arrives as an event.
  const asking = useRef(false);

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["workspace"] });
    void qc.invalidateQueries({ queryKey: ["app-notices"] });
  }, [qc]);

  const device = status?.id ? view.data?.devices.find((d) => d.id === status.id) : undefined;
  const on = Boolean(status?.on && device);

  /** Android said yes: Hearth makes this phone's key, and the app keeps it. */
  const start = useCallback(
    async (now: AppNoticesStatus) => {
      setBusy(true);
      setError(undefined);
      try {
        const made = await api<{ id: string; key: string }>("POST", "/api/notifications/app", {
          name: now.phone,
          ...(now.id ? { id: now.id } : {}),
        });
        hearthAppNotices()?.noticesStart(made.key, made.id);
        read();
        refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [read, refresh],
  );

  useEffect(() => {
    const answered = () => {
      if (!asking.current) return;
      asking.current = false;
      const now = appNoticesStatus(hearthAppNotices());
      if (now?.permission === "granted" && !now.on) void start(now);
    };
    window.addEventListener(APP_NOTICES_EVENT, answered);
    return () => window.removeEventListener(APP_NOTICES_EVENT, answered);
  }, [start]);

  if (!app) {
    if (!inAppWithoutNotices()) return null;
    return (
      <Section title="This phone" id="this-phone">
        <p className="max-w-2xl text-[0.9rem] leading-relaxed text-muted" data-testid="app-update">
          This version of the Hearth app can&apos;t show notifications yet. Update the app, then
          come back here.
        </p>
      </Section>
    );
  }
  if (!status?.supported) return null;

  const turnOn = () => {
    const now = read() ?? status;
    if (now.permission === "granted") return void start(now);
    asking.current = true;
    app.noticesAsk();
  };

  const turnOff = async () => {
    setBusy(true);
    setError(undefined);
    try {
      if (status.id)
        await api("DELETE", `/api/notifications/app/${encodeURIComponent(status.id)}`).catch(
          // Already removed in Hearth: the phone still forgets its key below.
          () => undefined,
        );
      app.noticesStop();
      read();
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const blocked = status.permission === "denied";
  const routeOn = (routeId: string) => {
    const route = ws.routes.find((r) => r.id === routeId);
    const channels =
      setRoute.isPending && setRoute.variables?.routeId === routeId
        ? setRoute.variables.channels
        : (route?.channels ?? []);
    return Boolean(device && channels.includes(device.id));
  };
  const toggleRoute = (routeId: string, next: boolean) => {
    const route = ws.routes.find((r) => r.id === routeId);
    if (!route || !device) return;
    const channels = next
      ? [...new Set([...route.channels, device.id])]
      : route.channels.filter((c) => c !== device.id);
    setRoute.mutate({ routeId, channels });
  };
  const toggleRequests = async (next: boolean) => {
    if (!device) return;
    setError(undefined);
    try {
      await api("PUT", `/api/notifications/app/${encodeURIComponent(device.id)}/requests`, {
        on: next,
      });
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Section title="This phone" id="this-phone">
      <div className="flex items-center justify-between gap-6" data-testid="this-phone">
        <div className="min-w-0">
          <p className="text-[0.95rem] text-ink">Notifications on this phone</p>
          <p className="text-[0.8rem] text-faint" aria-live="polite">
            <span key={String(on)} className="tr-swap">
              {on
                ? "On. They arrive while this phone can reach Hearth: at home, or anywhere with Tailscale on."
                : "Off. Turn them on to hear from Hearth on this phone, with no account anywhere."}
            </span>
          </p>
        </div>
        <Switch
          checked={on}
          onChange={(next) => {
            if (busy) return;
            if (next) turnOn();
            else void turnOff();
          }}
          label="Notifications on this phone"
        />
      </div>

      {blocked && (
        <div
          role="status"
          className="ar-rise mt-4 rounded-xl border border-warn/40 p-4 text-[0.88rem] text-ink"
          data-testid="this-phone-blocked"
        >
          <p className="leading-relaxed">
            Android is not letting Hearth show notifications on this phone
            {on ? ", so nothing will appear" : ""}. Allow them in Android&apos;s settings, then come
            back here{on ? "" : " and turn them on"}.
          </p>
          <Button className="mt-3" onClick={() => app.noticesSettings()}>
            Open Android&apos;s settings
          </Button>
        </div>
      )}

      {on && device && (
        <>
          <p className="mt-5 mb-1 max-w-2xl text-[0.82rem] leading-relaxed text-muted">
            Choose what this phone hears about. While notifications are on, Android shows one quiet
            line saying Hearth is listening: that is what lets them arrive within seconds.
          </p>
          <ul className="divide-y divide-line" data-testid="this-phone-categories">
            {(view.data?.categories ?? [])
              .filter((c) => c.id !== APP_OTHER_CATEGORY)
              .filter((c) => !c.route || ws.routes.some((r) => r.id === c.route))
              .map((c) => {
                const checked = c.route ? routeOn(c.route) : device.requests;
                const muted = checked && status.muted.includes(c.id);
                return (
                  <li
                    key={c.id}
                    className="flex items-center justify-between gap-6 py-3"
                    data-testid={`this-phone-${c.id}`}
                  >
                    <div className="min-w-0">
                      <p className="text-[0.92rem] text-ink">{c.name}</p>
                      <p className="text-[0.8rem] text-faint">{c.description}</p>
                      {muted && (
                        <p className="tr-swap mt-0.5 text-[0.78rem] text-warn">
                          Switched off in Android&apos;s settings, so it won&apos;t show.
                        </p>
                      )}
                    </div>
                    <Switch
                      checked={checked}
                      onChange={(next) =>
                        c.route ? toggleRoute(c.route, next) : void toggleRequests(next)
                      }
                      label={`${c.name}: on or off for this phone`}
                    />
                  </li>
                );
              })}
          </ul>
          <div className="flex flex-wrap items-center gap-3 pt-3">
            <Button
              tone="quiet"
              onClick={() => app.noticesSettings()}
              data-testid="this-phone-android"
            >
              Sounds and more in Android&apos;s settings
            </Button>
          </div>
        </>
      )}

      {(error ?? setRoute.error) && (
        <p role="alert" className={cx("mt-3 text-[0.84rem] text-bad")}>
          {error ?? (setRoute.error as Error).message}
        </p>
      )}
    </Section>
  );
}

/**
 * The "Hearth app" entry in the channels list, before any phone has it on: where to turn it on.
 * Each phone that does shows as a destination of its own, under the phone's name.
 */
export function AppNoticesHint() {
  const inApp = Boolean(hearthAppNotices());
  return (
    <span className="max-w-xs text-[0.78rem] text-faint" data-testid="app-notices-hint">
      {inApp ? (
        <a className="text-gold underline underline-offset-2" href="#this-phone">
          Turn it on for this phone
        </a>
      ) : (
        "Turned on from the Hearth app on your phone: open Notifications there, then This phone."
      )}
    </span>
  );
}
