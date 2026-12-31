# AGENTS.md

## Hard Invariants

### 1. Architecture
- **Routes:** Strictly `/`, `/setup`, `/app`, `/calendar`, `/shop`, `/settings`. No extra sub-routes.
- **SPA fallback:** every route must serve `index.html` (`vercel.json`, `netlify.toml`, `public/_redirects`).
- **Client APIs:** browser-only. Never use Node-only APIs or imports in `src/`; `tsconfig.json` exposes only `vite/client` types to app code.
- **Persistence:** one `localStorage` key, `drift.path.state.v1`, holding `{ profile, plan, progress }`. Validate strictly on load; never store credentials.

### 2. Configuration
- **AI env contract:** server-only `GEMINI_API_KEY`, optional `GEMINI_MODEL` (default `gemini-3.5-flash-lite`, fallback `gemini-2.5-flash-lite` on 429/503), optional `GEMINI_BASE_URL`. Every AI call goes through the shared helper in `server/ai.ts`. No `VITE_*` Gemini keys or secondary providers exist.
- **Env exposure:** `vite.config.ts` keeps `envPrefix: ['DRIFTPATH_PUBLIC_']`, so no key or model config reaches the client bundle.
- **Privacy:** no UI mentions of API keys, Gemini, AI models, or provider names. Warnings use generic wording ("live path service", "built-in starter path", "offline practice set"). Never read, print, copy, or commit `.env.local` or real keys.
- **No secrets in exports:** exported JSON contains only `app`, `version`, `exportedAt`, `profile`, `progress`.

### 3. Onboarding & Settings isolation
- Onboarding is five one-question steps (skill → level → daily time → goal → pace) with progress bar and Back/Next.
- Once a setup exists, onboarding is hidden. `/setup` without `?edit=1` redirects to `/`.
- The only edit entry point is **Settings → Edit setup & rebuild path** (`/setup?edit=1`). Rebuilding replaces the plan and resets progress to initial values.
- `<AdaptiveSlider />` keeps four semantic zones; `<CompilingScreen />` keeps four phases and cancellable compiles (`AbortController`).

### 4. AI behaviour
- Every failure returns the deterministic built-in starter path/practice set with an `AIErrorCode` (`missing-key`, `offline`, `rate-limited`, `auth`, `invalid-response`, `server-error`) and a plain warning. Never crash or white-screen.
- Cancellation (`AbortError`) is never converted into a fallback; it closes the overlay and keeps the user's answers/plan.
- Validate paths (15–40 nodes, 5 branches, unique ids, prerequisites exist, acyclic) and practice sets (2–5 questions, 4 unique options, integer `answerIndex` 0–3) strictly before use.
- Offline practice must be deterministic (seeded shuffle, no `Math.random`).

### 5. Progress math (pure functions in `src/lib/progress.ts`)
- XP: 20 per topic (once), 10 per review. Freeze: 80 XP, shelf max 3, start with 1.
- Completion: `round(completedValidNodes / totalNodes * 100)`.
- Percentile (simulated cohort, deterministic):
  `clamp(round(completion * 80 + min(12, streak * 2) + min(8, activeDaysLast7 * 8 / 7)), 0, 99)`, and `0` when there is no progress. UI must label it "Simulated cohort" and show the inputs/formula.
- Reviews: completing a topic schedules +1 day; successful reviews reschedule by 1, 3, 6, 12, 24, then +30 days (cap 30).
- Streak: next-day +1, same-day holds, a 1-day gap consumes a freeze to continue, longer gaps reset to 1.

### 6. Learning tree & mascot
- Tree layout lives in `src/lib/treeLayout.ts` (SVG viewBox `1200 × 820`, trunk + four canopy branches).
- Keep mouse-wheel zoom, two-pointer pinch, button zoom, drag pan, reset, center-on-current, click-to-inspect, and progressive labels (current/selected/hover at default zoom; all labels ≥ 1.35×; branch names ≥ 1.5×).
- Pippin (`src/components/Pippin.tsx`) keeps the seven states `idle`, `happy`, `thinking`, `confused`, `sad`, `angry`, `ultra_angry`. `ultra_angry` is reserved for a broken streak. Do not reintroduce owl, beak, or feather motifs, and never use another brand's name or logo.

### 7. Styling
- Chunky rounded cards (`.card-3d`) and tactile buttons (`.btn-3d`, `border-b-4`, `active:translate-y-[2px]`), `tabular-nums` for telemetry, bundled Fredoka/Nunito fonts, `prefers-reduced-motion` support.

### 8. Verification & deployment checklist
- [ ] `npm run verify` passes (typecheck → typecheck:e2e → lint → test → build), exit 0.
- [ ] `npm run test:e2e` passes against the production preview.
- [ ] `.env.local` is untracked and ignored; only `.env.example` with placeholders is committed.
- [ ] `GEMINI_API_KEY` (optional) is set in the host dashboard, never in the repo.
- [ ] `dist/` contains `_redirects`; `vercel.json`, `netlify.toml`, and `public/_redirects` stay intact.
- [ ] Run locally at `http://127.0.0.1:5173/`.
