# Investigation: how Hearth finds out why something is wrong

Status: **phases 1 to 3 built** (2026-12-11): the method, the new checks, Check my setup, and the first known problem. Phase 4 (the link reset, a plan the owner approves every time) is next. The replay with a real model is not run yet: it needs the owner's OK to use an AI account.

## Why

The owner's charter ("make self-hosting boring"): when something goes wrong, Hearth takes
responsibility for finding out why and fixing it. The person reporting it should never need to
know where to look. They will say "my movie keeps pausing", "everything is slow", "it's broken".

The incident that started this (2026-12-11): a show kept stopping with a loading circle. The
cause was the server's network card (Realtek RTL8125B on the `r8169` driver): its send queue
froze (`NETDEV WATCHDOG: transmit queue timed out`), so sending fell to about 2 MB/s with heavy
loss while receiving stayed fine. A link reset brought it back to about 90 MB/s. The
investigation took far too long, because it followed an old runbook instead of the evidence:

- The owner's own clues pointed at the server from the start: the file was local, lowering the
  quality didn't help, and the server itself felt slow.
- Settings were changed on guesses before anything was measured.
- The kernel log, which named the cause in one line, was read last.

Hearth could not have done better on its own. Three things it is missing:

1. **No method.** Ember knows how to build a timeline for intermittent problems, but nothing tells
   her to start from the symptom, measure the whole path, and prove the cause before fixing.
2. **Blind spots.**
   - The `system-errors` diagnostic would show the jam (checked on the real server: it is
     logged at error level), but buried among every other error of the last 24 hours. There is
     no kernel-only check, and no network card error or timeout counters.
   - There is no measure of resent data (TCP retransmits). The host-wide counters also hide
     containers on their own Docker network, which is where Plex runs. Measured on the real
     server: 0.03% resent host-wide, 2.6% inside Plex's own network.
   - There is no memory pressure or swap check, beyond a memory percentage.
3. **No memory of faults.** Each solved problem stays a story in Memory. It never becomes
   something Hearth watches for.

## What we build

Four parts. Each is useful on its own, and each builds on what exists: findings, analyzers, host
diagnostics, `draft_report`, and the repair ladder.

### 1. The method (Ember's prompt, plus a symptom map)

Ember investigates every "it's broken / slow / stopping" report the same way:

1. **Understand.** Read what the person said for what it rules in and out. Ask at most one or two
   plain questions that change the search: what were you doing, on which device, since when, is
   it everything or one thing, did anything change?
2. **Map the path.** Use the services, hosts and dependencies Hearth knows to write down the chain
   this complaint travels through. Playback, for example: player, home network, server's network
   card, media server, its disk.
3. **Measure broadly, read only.** Run the cheap checks along the whole chain before going deep
   anywhere. That includes the server's kernel log every time. No setting changes, and nothing
   touched on the person's own devices (TV, phone) without asking.
4. **Narrow down and prove.** Follow whatever stands out until one piece of evidence explains
   every symptom. A guess that explains only part of the symptoms is not the cause, and Ember
   says so.
5. **Fix, smallest safe step first,** through the existing plan and approval system.
6. **Check the same number again.** "Fixed" means the measurement changed, not that the change
   went in.
7. **Learn.** Write it up (`draft_report`) with cause, evidence, fix, check, and whether it was
   confirmed or inferred. Propose a known-problem entry when the fault has a signature that can
   be detected (part 3).

The symptom map is a small table in code (`investigation/symptoms.ts`) that turns plain-language
complaints into a starting path and a list of checks:

| They say | Path and first checks |
| --- | --- |
| stopping, buffering, loading circle | player sessions in the media server (bitrate, transcode, throttling), resent data and drops for the server and the media server's container, network card timeouts and errors, kernel log, disk reads, CPU |
| slow, laggy, takes forever | memory pressure and swap, load and CPU, disk wait, kernel log, network errors |
| can't reach it, page won't load | the service's container and health, DNS, reverse proxy, certificate expiry, listening ports |
| downloads stuck | VPN tunnel, torrent protection state, download client, indexers |
| it's broken (nothing else said) | the full sweep (part 2), then ask one question |

Known problems (part 3) make investigations faster, but they never replace the method. Ember
still measures and proves.

### 2. New read-only checks, and "Check my setup"

New entries in `DIAGNOSTICS` (`admin/host.ts`). Most come straight from `/proc` and `/sys`, with
no commands and no privileges:

| Check | Reads | What it catches |
| --- | --- | --- |
| `kernel-log` | `journalctl -k -p warning --since -24h` | driver faults, hardware errors, out-of-memory kills, disk resets |
| `network-health` | `/sys/class/net/*/statistics` (errors, drops), `/sys/class/net/*/queues/tx-*/tx_timeout`, link speed and duplex, the driver name | a frozen network card, a bad cable, a link that dropped to 100 Mb |
| `tcp-health` | `/proc/net/snmp` for the host, and for each running container through `/proc/<pid>/net/snmp` | resent data, for the host and for each container's own network |
| `pressure` | `/proc/pressure/{cpu,memory,io}`, swap in and out from `/proc/vmstat` | a machine that is thrashing, or waiting on its disk |


**Check my setup** is one read-only sweep. A person starts it with a button on Home, or by
telling Ember something is wrong.

- **What it runs:** Hearth's own readings (open findings, incidents, app health, storage,
  backups), plus the host checks above when host administration is on.
- **When host administration is off:** the sweep says what it could not see and how to turn it on.
  A gap is never reported as healthy.
- **What it returns:** findings, ranked, in plain words. Each says what is wrong, how sure Hearth
  is, the evidence, and the next step.
- **Time and audit:** it finishes in about a minute and is audited like any diagnostic.

### 3. Known problems (a catalogue that grows)

A known problem is code, in `investigation/known/*.ts`:

- **signature:** what to detect, from the readings above;
- **explain:** the plain-language finding;
- **evidence:** what to show;
- **fix:** the operation that resolves it, with its approval tier;
- **escalate:** what to recommend when it keeps coming back.

A new analyzer, `host.known-problems`, checks every signature on the normal schedule and opens
findings through the findings store. That means no repeat alerts, a recheck resolves them, and a
problem that comes back reopens with a count.

The first entry is **network card send queue frozen**:

- **Signature:** a `tx_timeout` counter goes up, or a `NETDEV WATCHDOG` line appears in the
  kernel log, or the resend rate stays above a set level while traffic is flowing.
- **Explain:** "Your server's network card stopped sending properly, which makes videos pause
  and remote access crawl."
- **Fix:** reset the network link. This is a new, narrow operation run by the elevated
  executor. It counts as **protected infrastructure**, so it needs the owner's approval of the
  exact plan.
- **Escalate:** if it happens twice in 7 days, recommend the permanent fix. For this card, that
  is the maker's own driver (`r8125`) with the current driver kept as a fallback, or an Intel
  network card. Ember gives the reasons for each.
- **At install:** Hearth reads the card and driver. If it is a known risky pairing, the setup
  says so on day one.

### 4. Learning loop

- Every finished investigation offers `draft_report`, as it already does. It now asks for the
  signature that gave the cause away, and whether the cause was confirmed or inferred.
- A report with a detectable signature becomes a suggestion for a known-problem entry. In this
  version that suggestion goes to the developers (us), not into the running install, because a
  known problem is code with a test.
- Later, not in this version: owners who opt in share anonymized, validated patterns (the
  signature and the fix only, never names, addresses, logs or files), so one person's incident
  protects everyone.

## What happens when this fails

The charter asks this of every feature:

- **A check can't run** (no permission, not Linux, a command is missing). It reports "couldn't
  look" with the reason. The sweep lists what it could not see.
- **A signature misfires.** A known problem opens as `suspected` until it has been seen more
  than once (`confirmAfter`). Ember proves it before suggesting a fix, and the reset needs
  approval anyway.
- **The fix does not help.** The verify step re-measures. If the number did not change, the
  finding stays open and Ember goes back to narrowing down.
- **Hearth itself is down.** Nothing here can see that. A watchdog outside Hearth is a separate,
  recommended follow-up.

## Testing

- Unit tests: each new check's parser, on real samples from the incident (the kernel line, sysfs
  counters, snmp tables).
- The known-problem analyzer, on fake readings: it opens, confirms, resolves on recheck, and
  reopens.
- **Replay test.** On a fake host that reproduces the incident's readings, Ember gets only "my show
  keeps pausing". She must name the network card, with evidence, without being steered and
  without changing anything. This runs with the test agent in CI, and with a real model before
  release.
- A real-host read on a Linux machine before release: the checks run, and the output is redacted
  and size-limited.

## Phases

1. **Method and checks:** the prompt, the symptom map, and the four new checks. Read-only, and the biggest gain for the least risk.
2. **Check my setup:** the sweep, the Home button, and the "what I couldn't see" list.
3. **Known problems:** the analyzer, the first entry, and the install-time check.
4. **The link-reset operation:** the protected tier, plan-only, with verify and before/after
   numbers.

## Decisions for the owner

1. Approve this design.
2. The link reset is a network change. Recommended: it stays a plan the owner approves every
   time. Automatic resets, only for owners who switch them on, come later and separately.
