# Security policy

Hearth manages people's servers, so security reports get priority over everything else.

## Reporting a vulnerability

Please don't open a public issue. Report it privately, either way:

- **GitHub:** the repository's **Security** tab, **Report a vulnerability** (a private advisory
  only the maintainers see).
- **Email:** hearth@dragonsoath.com, subject starting with `SECURITY`.

Include what you found, how to reproduce it, and the Hearth version (Settings, About). A proof of
concept helps; please don't test against anyone's installation but your own.

## What to expect

- An acknowledgement within 3 days.
- An assessment and a plan within 10 days.
- A fixed release as soon as it's ready, then a published advisory crediting you (unless you'd
  rather not be named).

## Supported versions

Only the latest release gets security fixes. Hearth tells you inside the app when a newer one is
out, and updating is one command (see [docs/INSTALL_RELEASE.md](docs/INSTALL_RELEASE.md)).

## Scope

In scope: the Hearth server and web app, its installers, the Android app, and the admin helper.
Especially welcome: ways around sign-in or the internet-only restrictions, ways for the AI to reach
secrets or root it shouldn't, and ways for a service's data (titles, logs, web pages) to make the AI
act. What Hearth means to enforce is written in [docs/TRUST.md](docs/TRUST.md).

Out of scope: the apps Hearth manages (report those upstream), and the AI's own judgement when you
have approved a plan.
