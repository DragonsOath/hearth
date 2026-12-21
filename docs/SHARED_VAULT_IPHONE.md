# Shared Vault on an iPhone

How someone invited to a Shared Vault folder shares from an iPhone, and the one thing Dragon's Oath
publishes for it: the **Hearth Camera** shortcut.

## What the person does

The invite page (apps/server/src/vault/join-server.ts) shows an iPhone three steps:

1. **Set up sharing.** Adds the Hearth Camera shortcut (below). Until the shortcut is published,
   the page asks them to make the album by hand instead: Photos, Albums, +, New Album,
   "Hearth Shared".
2. **Get the photo app.** Immich, from the App Store.
3. **Sign in to it.** **Show my sign-in** accepts the invite once and shows the server address,
   email and password, each with a Copy button. In Immich they choose only the **Hearth Shared**
   album for backup and turn on **Sync albums**.

Immich then copies the phone's Hearth Shared album to a server album of the same name, in their
own account. Every five minutes Hearth adds what arrived there to their folder, with a key it keeps
in its secret store that can only read albums and add to them (VAULT_IPHONE_PERMISSIONS). Only that
album is read, so a camera roll backed up by mistake is never shared.

Two differences from Android, both because of what Immich's iPhone app does:

- Taking a photo out of the album on the phone doesn't remove it from the vault (Immich's album
  sync doesn't carry deletions). Deleting it in the Immich app does.
- Photos go to the folder they joined last. There is no folder picker on the iPhone.

## The Hearth Camera shortcut (for Dragon's Oath to build and publish)

One shortcut for every Hearth, shared from Dragon's Oath's own Apple ID so no owner's name or
account is attached. Build it in the Shortcuts app on an iPhone:

1. **Choose from Menu**, prompt "Photo or video?", items **Photo** and **Video**.
   - Photo: **Take Photo** (Show Camera Preview on).
   - Video: **Take Video**.
2. **Find Albums** where **Name** is **Hearth Shared**, limit 1.
3. **If** the found albums have **no value**:
   - **Create Photo Album** "Hearth Shared" with the photo or video.
   - Otherwise: **Save to Photo Album**, with the album set to the **Find Albums** result (a
     variable, not one picked from your own phone, so it works on theirs).
4. Name it **Hearth Camera**, with the camera glyph and an orange colour.

Check on a real iPhone, with a fresh account if you can:

- The first run makes the album; later runs add to it.
- A video saves too.
- Adding it to the home screen (Share, Add to Home Screen) gives a one-tap Hearth Camera.
- The shared link's page shows no personal name.

Then **Share**, **Copy iCloud Link**, and put the link in `HEARTH_IPHONE_SHORTCUT`
(apps/server/src/vault/join-server.ts). The invite page then shows **Set up sharing** instead of
the by-hand album step.
