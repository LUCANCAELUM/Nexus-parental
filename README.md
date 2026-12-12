# Nexus Communication Intelligence

A parent dashboard for understanding and protecting a child's digital communication
environment — built to be honest about what it can and cannot actually see on each platform,
rather than pretending to monitor things it has no real access to.

This package contains a **working application** (a small Python server plus a plain-HTML/JS
parent dashboard and child page), a **clickable design prototype** with sample data, and the
**source for an Android companion app**. It does **not** include a signed, installable `.apk`
— building one requires Android Studio and a keystore, which this environment doesn't have (see
[Building the Android app](#building-the-android-app)). Everything else here runs as-is.

> **Read this before you rely on it for a real family.** This is a working, tested prototype,
> not a finished product. It has not had a professional security audit, and several of the
> features described in the original brief (live SMS/call access, reading WhatsApp or social
> media content) are **not technically possible** for a third-party app today — see
> [What this app can and can't actually do](#what-this-app-can-and-cant-actually-do).

---

## Contents

```
nexus-app/
├── server.py                   Entry point: the whole backend in one process
├── nexus/                      Server logic, no third-party dependencies
│   ├── store.py                SQLite schema + password/token helpers
│   ├── service.py               Validation, alert rules, dashboard & report building
│   ├── analysis.py             Keyword-rule indicators + optional Claude API assessment
│   ├── platforms.py             The platform capability matrix (what each app really allows)
│   └── demo.py                 Fictional sample family, only loaded with --demo
├── static/                      The parent dashboard and child page (plain HTML/CSS/JS)
│   ├── index.html, app.js      Parent dashboard
│   ├── child.html, child.js    Child's own page: pairing + "what my parent can see" + Report
│   └── style.css
├── tests/test_server.py        Automated tests (10 cases) — see "Running the tests"
├── prototype/nexus-prototype.html   The original clickable, all-sample-data prototype
├── android-companion/           Android Studio project (source only, not compiled)
└── docs/
    ├── ANDROID_PERMISSIONS.md  Why the Android app asks for what it asks for (and not more)
    └── requirements-brief.txt  The original module brief this was built from
```

---

## Quick start (the real app)

Requires only Python 3.9+ — no `pip install` needed, everything is standard library.

```bash
cd nexus-app
python3 server.py --demo
```

Then open **http://127.0.0.1:8000** in a browser. Sign in with:

```
Email:    demo@nexus.example
Password: demo-password-123
```

That loads a fictional two-child family (one Android, one iPhone) with two weeks of sample
usage, some sample calls/texts, and three sample child-submitted reports, so every screen has
something real to show. Open **http://127.0.0.1:8000/child** in a second tab to see the child's
own page (it will ask for a pairing code — generate one from the parent dashboard's
**Integrations** page first).

### Running it for your own family (no sample data)

```bash
python3 server.py
```

The first time you open http://127.0.0.1:8000 you'll be asked to create the parent account
(one email + password; this build supports one parent account per server, by design — see
below). Everything is stored in `./data/nexus.db` (plain SQLite — open it with any SQLite
browser if you want to inspect or back it up).

To let your own phone reach it over your home Wi-Fi instead of only `127.0.0.1`:

```bash
python3 server.py --host 0.0.0.0 --port 8000
# then from a phone on the same network: http://<your computer's LAN IP>:8000
```

Running the server this way is for trying it out at home, not for exposing it to the internet.
If you want remote access (e.g. your child's phone is not on your home Wi-Fi), put it behind a
real reverse proxy with HTTPS (nginx, Caddy, or a service like Tailscale) and start it with
`--secure-cookie` once it's served over HTTPS. **Do not expose port 8000 directly to the
internet.**

### Turning on the optional AI assessment

The rule-based indicator checks (`nexus/analysis.py`) always run and need nothing extra. If you
also want Claude to give a second opinion on anything your child submits through the Report
screen, set an API key before starting the server:

```bash
export ANTHROPIC_API_KEY=sk-ant-...
python3 server.py
```

With no key set, the "Also let Nexus's AI take a closer look" checkbox on the child's Report
page simply does nothing extra (the rule-based check still runs) — the Integrations page tells
you plainly whether this is on.

### Running the tests

```bash
python3 -m unittest tests.test_server -v
```

All 10 tests pass as shipped. They cover: account setup and its password-length check, rejecting
a duplicate setup, wrong-password login, adding a child, rejecting an invalid OS value, the full
pairing-code → device-token flow (including that a used or wrong code is rejected), that a
child-submitted message matching a grooming-style pattern produces a HIGH alert, that malformed
usage data is rejected rather than silently stored, that call/SMS ingestion is refused for an
iPhone child, and that an unauthenticated or unknown request is rejected.

---

## What this app can and can't actually do

This is the most important section. The original module brief asked for SMS monitoring, call
intelligence, WhatsApp safety analytics, and social-media safety centers across eleven
platforms. Some of that is genuinely possible for a transparent, consent-based app today; a lot
of it is not, because of how these platforms and app stores actually work. This build is honest
about the difference, both in the UI (every stat that can't be read says so, instead of showing
a zero) and here:

| Area | What's real in this build | What would need more work, and why |
|---|---|---|
| **SMS** | The server accepts metadata (sender, time, direction) at `/api/device/events` and stores it, but the Android companion app included here **does not** call this endpoint. | Reading real SMS requires the app to become the phone's **default SMS app**, which puts it inside Google Play's SMS/Call Log permission policy. That policy lists specific approved use cases; parental monitoring is not currently one of them. Shipping this risks Play rejecting or removing the app. See `docs/ANDROID_PERMISSIONS.md`. |
| **Calls** | Same as SMS: the server can store call metadata, but the companion doesn't collect it. | Needs the default **Phone app** role, same Play-policy exposure as SMS. Call **recording** is never implemented anywhere in this project, on purpose — see below. |
| **WhatsApp** | Screen-time minutes (Android only, via Usage Access) and a daily limit with alerts. | Message content is end-to-end encrypted. No third-party app — including this one — can read it, and this project does not attempt to. WhatsApp's own parent-managed/teen-account controls are explained in the UI instead. |
| **Instagram, Facebook, TikTok, Snapchat, Telegram, X, Discord, YouTube** | Same as WhatsApp: Android screen time, limits, and alerts; the UI explains each platform's **own** family-safety tool (Meta Family Center, TikTok Family Pairing, etc.) since those are the real way to get more visibility. | None of these platforms expose a child's messages, friends list, or supervision data to a third-party app like this one. Any product that claims otherwise is either using the platform's own official parental tool (which belongs to that platform, not a third party) or is not being honest about its access. |
| **iPhone (any feature)** | Nothing is collected automatically. The child's Report screen still works. | Apple's Screen Time / Family Controls APIs are deliberately sealed: an app that uses them can show usage *on the device* but cannot export it elsewhere. This is a platform limitation, not a gap in this project. |
| **Child-submitted reports** | Fully working: text and/or a screenshot (PNG/JPEG, 3&nbsp;MB max), checked against keyword-based rules, optionally also sent to the Claude API for a second assessment, surfaced as an alert with suggested actions and conversation openers. | Nothing — this is the most reliable signal source for any of these platforms, and it's the one the brief explicitly allowed ("user-initiated reporting"). |
| **AI threat detection** | A small, auditable set of regex rules in `nexus/analysis.py`, always on. Optional real Claude API call, only on content the child chose to submit, only if you provide an API key. | The rules are intentionally simple and will both miss things and over-flag things — they are a prompt to have a conversation, not a verdict. The UI says this everywhere an alert appears. |

### Why call recording isn't a feature

A parent asked, in the course of building this, for call recording to be added. It wasn't,
for two reasons that don't depend on how the feature is framed: recording a phone call without
the other party's knowledge is illegal in many jurisdictions regardless of who starts the
recording, and the original module brief itself rules this out ("never secretly record phone
conversations or intercept calls"). This line is permanent in this project, not a placeholder.

### Design choice: one parent account per server

This build treats the server as something a family runs for itself (your computer, your `data/`
folder, your database) rather than a multi-tenant hosted product. `POST /api/setup` can only be
called once; after that, only `/api/login` works. If you want several unrelated families on one
server, that's a real (and reasonable) feature to add, but it changes the security model
(you'd need per-family data isolation, rate limiting per account, etc.) and wasn't something the
brief asked for, so it's left out rather than built halfway.

---

## How the pieces fit together

```
            ┌──────────────────────┐        pairing code (15 min, one-time)
            │   Parent dashboard   │ ───────────────────────────────┐
            │  (static/app.js)     │                                 ▼
            └─────────┬────────────┘                      ┌───────────────────┐
                      │ session cookie                    │   Child's page    │
                      ▼                                    │  (static/child.js)│
            ┌──────────────────────┐   device token         └─────────┬──────────┘
            │   server.py (API)    │ ◄──────────────────────────────── │
            │  + nexus/*.py logic  │                                   │ reports (text/screenshot)
            └─────────┬────────────┘                                   │
                      │                                                │
                      ▼                                                │
            ┌──────────────────────┐   usage minutes, every ~6h        │
            │   SQLite (data/)     │ ◄── Android companion app ────────┘
            └──────────────────────┘    (android-companion/)
```

- The **parent** signs in once (`/api/setup` then `/api/login`), gets an HttpOnly session
  cookie, and uses the dashboard to add children, generate pairing codes, set limits, review
  alerts and download reports.
- The **pairing code** is a short-lived (15 minute), single-use, 8-character code the parent
  generates for one child. Entering it — on the child's own page, or in the Android companion —
  exchanges it for a long-lived device token, scoped to exactly that child.
- The **Android companion** uses that device token to upload app-usage minutes periodically, and
  links out to the same child web page for reporting rather than re-implementing it natively.
- The **child's page** (`/child`) works from any phone's browser, Android or iPhone, with no app
  install needed at all — the Android companion only adds automatic usage sync.

---

## Security notes (what's actually implemented, and what's deliberately out of scope)

Implemented:
- Passwords hashed with PBKDF2-HMAC-SHA256, 600,000 iterations, random salt per password.
- Session and device tokens are random 256-bit values; only their SHA-256 hash is stored, so a
  database leak doesn't hand over usable tokens.
- Login and pairing-code attempts are rate-limited per IP (8 attempts / 10 minutes).
- All inputs are validated server-side (types, lengths, date ranges, enums) — see
  `nexus/service.py`; malformed input is rejected with a clear error, never silently coerced.
  This is tested in `tests/test_server.py`.
- Screenshots are checked for real PNG/JPEG file signatures (not just trusting the declared
  content type) and capped at 3&nbsp;MB.
- Security headers on every response (`X-Content-Type-Options`, `X-Frame-Options`,
  `Content-Security-Policy`, `Referrer-Policy`).
- A custom header requirement (`X-Nexus: 1`) on every POST blocks simple cross-site form
  submissions, since browsers won't attach a custom header without a CORS preflight that this
  server doesn't answer.
- Report rate limiting (30 per child per day) so the child's own reporting page can't be used to
  flood the database.

Deliberately out of scope for this prototype (call these out before using it for real):
- **HTTPS termination.** `server.py` speaks plain HTTP. Put it behind a reverse proxy (nginx,
  Caddy) or a tool like Tailscale/ngrok for anything beyond your own home network, and pass
  `--secure-cookie` once it's behind HTTPS.
- **A production-grade web server.** `http.server`'s `ThreadingHTTPServer` is fine for a family
  of a few people on a home network; it is not meant to face the open internet at any scale.
  If you outgrow it, the business logic in `nexus/*.py` is already separated from the HTTP
  layer in `server.py`, so swapping in Flask/FastAPI later is a server.py-only change.
- **Email verification / password reset.** There's one parent account; if you forget the
  password, stop the server and delete `data/nexus.db` (you'll lose all data) or edit it
  directly with a SQLite tool.
- **Automated or third-party penetration testing.** This has been tested by its own author
  (see "Running the tests") and reviewed for the issues above, not independently audited.

---

## Building the Android app

The source in `android-companion/` is a standard Gradle/Android Studio project (Kotlin,
`compileSdk 34`, `minSdk 26`). This environment has no Android SDK, so no `.apk` is included.
To build one:

1. Install [Android Studio](https://developer.android.com/studio).
2. Open the `android-companion/` folder as a project.
3. Let Gradle sync (it will download the Android Gradle Plugin and dependencies).
4. **Build > Build Bundle(s) / APK(s) > Build APK(s)**, or run it on a connected device/emulator
   directly from Android Studio.
5. Read `docs/ANDROID_PERMISSIONS.md` first — it explains exactly which permissions the app
   requests, which it deliberately does not, and why.

What it does once installed: on first launch, enter your server's address and a pairing code
generated from the parent dashboard's Integrations page; grant the Usage Access permission when
prompted; from then on it syncs app-usage minutes roughly every six hours in the background (via
WorkManager) and shows a button that opens the same child web page for reporting.

---

## The design prototype

`prototype/nexus-prototype.html` is the original clickable mockup built before the working app
above: every number in it is invented sample data, nothing is saved, and the "AI check" box runs
a tiny in-browser keyword demo rather than a real model. It's kept here for reference since it
was shared earlier in this project, but the application above supersedes it — the real app has
real persistence, real accounts, and a real (if intentionally simple) analysis pipeline.

---

## Developer

Name: *[add developer name]*
Email: *[add contact email]*
Website / GitHub: *[add link]*

*(These are placeholders. Tell Claude your details, or edit this section and the matching "About
& Support" page in `static/app.js` (the `viewAbout` function) directly.)*

## Support this project

If Nexus is useful to your family and you'd like to support its development:

M-Pesa: *[add Till number, Paybill + account, or phone number]*
PayPal / bank transfer: *[add details]*

*(No payment details have been supplied, so these are left as placeholders rather than
invented. They appear the same way, clearly marked, on the app's own "About & Support" page.)*

---

## Original brief

The full original module brief this was built from is kept at
`docs/requirements-brief.txt` for reference.
