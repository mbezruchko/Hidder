# Chrome Web Store — listing copy

Paste these into the Web Store Developer Dashboard when creating the listing.
Assets you still need to make yourself are listed at the bottom.

---

## Name (≤ 45 chars)

Hidder — screen-share privacy

## Summary / short description (≤ 132 chars)

Frosts passwords, logins, emails and other sensitive fields in your captured video while you share your screen.

## Category

Privacy & Security  (alt: Productivity / Workflow & Planning)

## Language

English

---

## Detailed description

Share your screen. Keep your secrets.

Hidder frosts sensitive fields — passwords, logins, emails, API tokens, private
tabs — the instant you start sharing your screen, so the people on the call see
your demo but never your credentials.

It works on the video, not on your screen. Hidder never changes what you see. It
intercepts the captured stream and pixelates the risky regions before they reach
anyone else — on your own display everything stays perfectly readable.

WHY YOU'LL WANT IT
• Real pixelation, not a soft blur — masked text is genuinely unreadable.
• Works with full-screen, single-window, and single-tab shares.
• Keeps up as you scroll, zoom, or drag windows around.
• Drops the masks the moment you switch to another app — no gray boxes floating
  over the window you moved to.
• One frosted panel with a single toggle: on means protecting; off shows you
  exactly what would be exposed.

PRIVATE BY DESIGN
Everything runs inside your browser. No servers, no accounts, no analytics —
nothing about your screen or your pages ever leaves your machine. The only thing
Hidder stores is a single on/off preference.

Open the panel from the toolbar icon, flip it on before your next call, and stop
worrying about what's on screen.

---

## Single purpose (required field)

Hidder's single purpose is to mask sensitive on-screen fields (passwords,
logins, emails, tokens) inside a browser screen-sharing capture so they are not
visible to viewers, while leaving the user's own display unchanged.

## Permission justifications (required per permission)

host_permissions "<all_urls>" / content scripts on all sites:
A screen share can capture any website, so the extension must be able to locate
and mask sensitive fields on whatever page the user is sharing. Page structure is
read only to position masks in the captured frame; no page content is recorded,
stored, or transmitted.

scripting:
Injects the field-tracking and masking scripts into pages — including tabs that
were already open when the extension was installed or updated — so protection
works without requiring a manual page reload.

storage:
Persists a single boolean (protection enabled on/off) in chrome.storage.local so
the user's choice survives between sessions. No other data is stored.

Remote code: none. All executable code (including the masking worker) is bundled
in the package; the extension makes no network requests of its own.

## Data usage disclosures (Privacy practices form)

- Does this item collect or use user data? → No.
- Personally identifiable information: No.
- Health / financial / authentication / personal communications / location /
  web history / user activity / website content collected: No.
- Sold to third parties: No. Used for unrelated purposes: No. Used to determine
  creditworthiness: No.
- Privacy policy URL: https://mbezruchko.github.io/hidder/privacy.html

---

## Assets to upload

- [x] Store icon 128×128 — public/icons/icon128.png
- [ ] Screenshots 1280×800 (or 640×400), 1–5 required. Suggested:
      1. The floating panel open over a real page (protecting state).
      2. A screen-share preview showing fields frosted (the landing hero demo).
      3. The panel in its "off / exposed" state for contrast.
- [ ] Small promo tile 440×280 (optional, recommended).
- [ ] Marquee 1400×560 (optional).

## Package to upload

Run `npm run package` → upload the generated `hidder.zip`.
