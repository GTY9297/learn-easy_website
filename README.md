# JustLearn

**JustLearn — Master Any Skill in 15 Minutes a Day.** A local-first learning and habit workspace that turns one skill or habit into a branching learning tree, then keeps you moving with short practice gates, spaced reviews, honest streaks, and a deterministic simulated-cohort percentile.

Built with **React 18 + Vite 6 + TypeScript (strict) + Tailwind CSS 3**. There is no database, no login and no telemetry: your setup and progress live in `localStorage`. AI generation runs through a server-side route (`/api/ai/tree`, `/api/ai/questions`) whose provider keys stay on the server.

---

## Quick start

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # strict typecheck + production bundle in dist/
npm run preview    # serve dist/ locally
```

On Windows, if Node is not on the default PATH, prefix commands with
`$env:PATH = "$env:LOCALAPPDATA\Programs\nodejs;$env:PATH"` and use `npm.cmd` / `npx.cmd`.

| Script | What it does |
| --- | --- |
| `npm run dev` | Vite dev server |
| `npm run build` | `tsc --noEmit` then `vite build` into `dist/` |
| `npm run preview` | Serves `dist/` with SPA fallback |
| `npm run typecheck` | Strict TypeScript check of the app |
| `npm run typecheck:server` | Strict TypeScript check of the server AI route + Vite plugin |
| `npm run typecheck:e2e` | Strict TypeScript check of the Playwright specs and config |
| `npm run lint` | ESLint 9 (flat config) |
| `npm run test` | Vitest unit suite (`src/**/*.test.ts` + `server/**/*.test.ts`, Node environment) |
| `npm run test:e2e` | Playwright suite against the production preview build |
| `npm run verify` | `typecheck` → `typecheck:server` → `typecheck:e2e` → `lint` → `test` → `build` |

E2E notes: Playwright drives the locally installed **Google Chrome** (`channel: 'chrome'`, override with `PW_CHANNEL=msedge`). The config builds the app and serves it with `vite preview` on port 4173 (`PW_PORT` to change) so tests exercise the production artifact. Every E2E test fails on any `pageerror` or `console.error`.

---

## Routes

| Route | Page | Notes |
| --- | --- | --- |
| `/` | Workspace overview | Hero with current focus, learning tree, progress/percentile, and the compact practice launcher. First run redirects to `/setup`. |
| `/setup` | One-question-at-a-time onboarding | Only rendered when no setup exists, or with `?edit=1` (used by Settings). With a saved setup, a plain `/setup` visit redirects to `/`. |
| `/app` | Tree-first workspace | Same tree, progress, and practice sections with a compact tree header; deep-linkable and reload-safe. |
| `/calendar` | Reviews & rhythm | Spaced-repetition due queue, upcoming reviews, daily goal, streak, freezes, and last-7-days activity. |
| `/shop` | Rewards | Redeem 80 XP for a streak freeze (shelf max 3). |
| `/settings` | Settings | Profile summary, the **only** edit-setup entry point, engine status + recompile, JSON export, reset progress, reset everything. |

Routing lives in `src/lib/router.ts` plus History API glue in `src/App.tsx`:

- Unknown paths and trailing-slash variants normalize to canonical routes (`/nope` → `/`, `/app/` → `/app`).
- No saved state → `/setup`. Saved state + `/setup` without `edit=1` → `/`.
- History `pushState`/`replaceState` are used throughout; `document.title` is set per route; nav links carry `aria-current="page"`.

---

## Onboarding & settings isolation

Onboarding asks five questions, **one per screen**, with a progress bar, Back/Next, and Pippin hosting:

1. **Skill or habit** — free text (2–60 characters) or a quick-pick chip.
2. **Current level** — New to it / Know the basics / Comfortable / Advanced.
3. **Daily time** — `<AdaptiveSlider />` from 10 to 60 minutes in 5-minute steps, with four semantic zones (Light, Steady, Focused, Deep) and live weekly/session math.
4. **Goal** — Build a habit / Finish a project / Level up at work / Learn for fun.
5. **Pace** — Gentle / Steady / Focused / Intense, with a summary of every answer before compiling.

While compiling, `<CompilingScreen />` shows four phases, an elapsed timer, a progress bar and a **Cancel** action backed by `AbortController`. In edit mode there is also **Keep current plan**, which leaves the saved plan untouched.

After completion the onboarding UI is unmounted. It is not rendered on any workspace route, a plain `/setup` visit redirects home, and the setup questions are only reachable through **Settings → Edit setup & rebuild path** (`/setup?edit=1`). Rebuilding from Settings replaces the plan and resets progress to a clean initial state, so completions can never point at stale topic ids.

---

## Server-side AI generation route

Tree and mastery-question generation run through a same-origin server route mounted by `server/vite-plugin-ai.ts` in both `vite` (dev) and `vite preview`, and reusable from any Node HTTP server via `createAIMiddleware`:

- `POST /api/ai/tree` with `{ input: TreeInput }` → `{ ok: true, provider, tree }` or `{ ok: false, error: { code, reason, status } }`
- `POST /api/ai/questions` with `{ input: TopicQuizInput }` → `{ ok: true, provider, questions }` or the same error envelope

Secrets are read from the **server environment only**, per request. Client code calls the route; it never reads any Gemini key, never sees a key, and `vite.config.ts` restricts `envPrefix` to `DRIFTPATH_PUBLIC_`.

| Variable | Required | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | Optional (primary) | Gemini credential. If unset, the route returns `missing-key` unless Top Billing is configured. |
| `GEMINI_MODEL` | Optional | Defaults to `gemini-3.5-flash-lite`. The fallback `gemini-2.5-flash-lite` is used only after HTTP 429/503. |
| `GEMINI_BASE_URL` | Optional | OpenAI-compatible base URL. Defaults to `https://generativelanguage.googleapis.com/v1beta/openai/`. |

- Copy `.env.example` to `.env.local` for local development, or set the same names in the host dashboard. `.env`, `.env.local` and other `.env.*` files are git-ignored; only `.env.example` with placeholders is committed. Never commit real credentials.
- `GEMINI_API_KEY` is the only credential; `VITE_*` Gemini keys and secondary provider keys are ignored. Successful live responses are cached in memory per prompt and identical in-flight requests are deduplicated.
- **Model ladder:** one configurable cheap model (`GEMINI_MODEL`, default `gemini-3.5-flash-lite`), with `gemini-2.5-flash-lite` as fallback only after HTTP 429/503 retries. Each call asks for strict JSON Schema output (`response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } }`), retried with `{ type: 'json_object' }` and then plain `{ model, messages }` only when a gateway rejects the format/optional fields with HTTP 400/422. Output is always validated again on the server; reasons are sanitized and provider keys redacted before anything reaches the browser.
- **Tree schema** (`TREE_JSON_SCHEMA`): `{ goal, learnerName, startingLevel, constraints, branches, prereqs }` with 4–6 branches (5 by default) and 2–4 topic nodes per branch; ids are unique lowercase slugs; learner identity fields (`learnerName`, `startingLevel`, `constraints`) are always taken from the submitted input, never from model prose.
- **Question schema** (`QUESTIONS_JSON_SCHEMA`): 1–3 questions, each with a unique slug id, prompt, 3–4 unique options, integer `answerIndex`, short explanation, and a 1-line `pippinCue` shown beside the question in Pippin's drawer.
- **No silent template fallback.** A failed live request returns `{ ok: false, error }` with the real HTTP status and sanitized message; nothing is cached and no template tree/questions are shown. The UI displays an error banner with **Retry** and a clearly labelled **Demo Fallback** button. Only clicking Demo Fallback builds the deterministic tree/questions, labels them `DEMO FALLBACK`, persists the tree as `source: 'fallback'` with the failure reason, and never caches questions as live.
- **Caching:** successful live trees and questions are cached in `localStorage` under `drift.path.tree.cache.v1` and `drift.path.quiz.cache.v2`, keyed by the full learner profile (name, skill, level, goal, deadline, constraints) and, for questions, branch + topic ids. Fallback results are never cached.
- **Error codes:** `missing-key` (503), `offline` (503), `rate-limited` (429), `auth` (401/403), `bad-request` (400), `invalid-response` (502), `server-error` (5xx). Cancellation (`AbortError`) is never converted into an error banner or fallback: the request is aborted and the learner's answers/tree stay untouched.
- **Proof command (PowerShell):** start the dev server with `GEMINI_API_KEY` set in the process environment, then `POST http://127.0.0.1:5173/api/ai/tree` with a non-Karate profile such as `{"input":{"learnerName":"Pranav","skill":"Watercolor","level":"New to it","goal":"Paint a landscape","deadline":"6 months","constraints":["Project-first"]}}` and check that the response is `ok: true`, `provider: "gemini"`, and the branches mention watercolor concepts rather than Karate or a built-in template.

---

## Feature reference

### Learning tree

- SVG layout in `src/lib/treeLayout.ts` on a `1200 × 820` viewBox: a trunk of **Foundations** nodes rising from the roots to the canopy split, then four branches — **Core Concepts**, **Guided Practice**, **Real Project**, **Mastery** — fanning out at roughly −58°, −26°, +26°, +58° with smooth quadratic paths.
- States: **completed** (green with check), **current** ("You are here" label, blue with pulse ring), **upcoming** (purple, unlocked), **locked** (grey with a lock-step prerequisite gate). Legend sits inside the viewport.
- Interactions: mouse-wheel zoom toward the cursor, two-finger pointer pinch zoom, button zoom in/out (`0.65×`–`3.4×`), drag to pan with pointer capture, **Reset view**, **Center on current** (1.55× centered on the current node), and click/keyboard-select any node to open the inspector card with summary, state, estimate, and a **Practice this topic** / **Review this topic** action when unlocked.
- Progressive labels: at default zoom only the current/selected/hovered topic is labelled; at `≥ 1.35×` every topic label appears; at `≥ 1.5×` branch names appear at the branch tips.

### Progress & percentile (deterministic)

All rules are pure functions in `src/lib/progress.ts`:

- **XP:** +20 per topic completion (once), +10 per completed review. A streak freeze costs 80 XP (shelf max 3); new users start with 1. Freezes are spent automatically only when exactly one day was missed.
- **Completion %:** `round(completedValidNodes / totalNodes × 100)`; ids not present in the current plan are ignored. The 23-node starter path therefore moves in ~4.35% steps.
- **Simulated-cohort percentile:**
  `round(completion × 80 + min(12, streak × 2) + min(8, activeDaysLast7 × 8 / 7))`, clamped to `0..99`, and `0` when there is no progress (`completion = 0` and `XP = 0`). It uses no randomness and is recomputed from progress, streak, and the last 7 days of activity only — so it is stable across reloads. The UI labels it "Simulated cohort" and prints the inputs and formula next to the value.
- **Spaced repetition:** completing a topic schedules a review tomorrow (interval 1 day). Successful reviews reschedule to +1, +3, +6, +12, +24, then +30 days (cap 30). The header nav shows a due-count badge, `/calendar` lists due and upcoming reviews, and the hero CTA prioritises a due review.
- **Streak & daily goal:** first active day = 1; next-day activity increments; same-day repeats hold; a 1-day gap consumes a freeze and keeps the streak; a longer gap (or 1-day gap with no freeze) resets to 1 and shows Pippin `ultra_angry` / "Streak broken". Status derives from today's logged minutes against the daily target: `new`, `safe` (goal met), `at-risk`, `protected` (freeze ready for a missed day), or `broken`.
- **Daily goal:** the hero shows `todayMinutes / dailyMinutes`; practice sessions add the topic's estimated minutes to the day's log.

### Practice

- Three questions per session (AI-generated when configured, otherwise deterministic from path data with seeded shuffling). Passing requires ⌈2/3⌉ correct — 2 of 3.
- Immediate per-question feedback with the explanation and highlighted correct/incorrect options; a retry path that never removes progress; the result card shows score, XP earned, next review, and Pippin's reaction.
- Completions unlock dependents; `Recompile` from Settings or "Retry live path" preserves XP/streak and reconciles completions/reviews against the new node ids.

### Pippin

`src/components/Pippin.tsx` is a rounded pebble / compass mascot (no owl, beak, or feathers) with seven states — `idle`, `happy`, `thinking`, `confused`, `sad`, `angry`, `ultra_angry`. `ultra_angry` is reserved for a broken streak. States map to hosting, compiling (spinning halo), success, errors/fallback, and rewards. Animations respect `prefers-reduced-motion`.

### Export / reset

- Stored under `localStorage["drift.path.state.v1"]` as `{ profile, plan, progress }`, strictly validated on load (bad shapes are discarded).
- **Export progress JSON** downloads `justlearn-<skill>-progress.json` with `{ app: 'JustLearn', version: 1, exportedAt, profile, progress }`.
- **Reset progress** keeps your setup and path and resets XP, streak, freezes, activity, completions and reviews to initial values.
- **Reset everything** clears the storage key and returns to onboarding.

---

## Architecture

```
src/
  types.ts                    Shared domain types and option lists
  main.tsx                    React root + bundled fonts
  index.css                   Tailwind layers, 3D button/card primitives, Pippin animations
  App.tsx                     Routing, persistence, compile/recompile, practice modal, toasts
  lib/
    date.ts                   Local ISO date parsing, add, diff, formatting
    fallbackPlan.ts           23-node deterministic starter curriculum
    ai.ts                     Gemini request, strict validators, error mapping, fallback practice, seeded shuffle
    progress.ts               Node states, completion, percentile, streak/freeze, reviews, reconcile
    treeLayout.ts             Tree geometry + smooth branch paths
    router.ts                 Route resolution, titles, edit-setup detection
    storage.ts                Strict localStorage load/save/clear, export, download helper
    __tests__/                Vitest suites (ai, progress, core: config/date/router/storage)
  components/
    AppHeader, Onboarding, AdaptiveSlider, CompilingScreen, Workspace, LearningTree,
    ProgressPercentile, PracticeModal, ReviewPage, ShopPage, SettingsPage, Pippin
e2e/
  smoke.spec.ts               Playwright end-to-end coverage
public/
  _redirects, favicon.svg, mascot/pippin.svg
```

Design primitives live in `src/index.css` (`@layer components`): `.card-3d` (rounded-3xl, `border-2 border-b-4`) and `.btn-3d` (tactile `border-b-4`, presses with `active:translate-y-[2px]`). Fonts are bundled via `@fontsource-variable` (Fredoka for display, Nunito for body), so the app works offline. Telemetry numbers use `tabular-nums`.

---

## Deployment (Vercel, Cloudflare Pages, Netlify)

The build is a static SPA in `dist/` with absolute base `/`, so every host must serve `index.html` for unknown paths:

- **Vercel** — `vercel.json` runs `npm run build`, publishes `dist`, framework `vite`, and rewrites `/(.*)` → `/index.html`.
- **Cloudflare Pages** — build command `npm run build`, output directory `dist`. `public/_redirects` (`/* /index.html 200`) is copied into `dist/_redirects` and serves the SPA fallback. Set `GEMINI_API_KEY` (and optional model/base URL) in the Pages project's environment variables.
- **Netlify** — `netlify.toml` builds and publishes `dist` with a `/*` → `/index.html` 200 redirect; `public/_redirects` covers drag-and-drop/CLI deploys.
- No Node-only APIs are used in client code (`tsconfig.json` limits app types to `vite/client`), and deep links such as `/app`, `/calendar`, `/shop`, `/settings` work on hard refresh.

```bash
npm run build
# Vercel:           vercel deploy --prod
# Cloudflare Pages: npx wrangler pages deploy dist --project-name <name>
# Netlify:          netlify deploy --prod --dir=dist
```

---

## Testing

- **Unit (Vitest, Node):** `3` files, `36` tests — starter plan structure, Gemini config contract, request shape, all fallback error codes, cancellation, cycle rejection, practice validation/fallback/determinism, tree layout geometry/bounds, progress/XP/streak/freeze/review transitions, exact percentile formula, date helpers, router guards, storage validation and export.
- **E2E (Playwright, Chrome, 1440×950 + a 390×844 mobile pass):** `e2e/smoke.spec.ts` — first-run onboarding/guards/persistence, tree zoom/pan/pinch/reset/center/inspect/deep-link, practice pass + retry, deterministic percentile, reviews due flow, freeze redemption, JSON export, reset progress/everything, Settings-only setup editing + rebuild, and mobile overflow checks.

```bash
npm run verify && npm run test:e2e
```

---

## Boundaries

- The percentile compares you against a **simulated** cohort derived from your own progress; it is not real peer data and is labelled as such in the UI.
- Path, lesson, practice and tutor generation call the server route `/api/ai/*`, which reads `GEMINI_API_KEY` on the server only. The browser never sees a key.
- Progress is per-device (`localStorage`); there is no sync or account system by design. Use Export JSON to back it up.
