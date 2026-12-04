# Tech Stack

Last verified: 2026-12-04
Primary sources: `package.json`, `package-lock.json`, `next.config.ts`, `tsconfig.json`, `src/db/schema.ts`

- **Framework:** Next.js 16.4.6 (App Router) — React 19, TypeScript 5. 16.2.6 → 16.4.6 on 2026-12-04 (PR #8, security: image optimizer/`use cache`/Server Action advisories; sharp 0.35.6, postcss 8.5.23). `eslint-config-next` 16.4 adds the warning `@next/next/no-location-assign-relative-destination` — the 5 hits are deliberate hard navigations (`/w/<id>`, `/api/auth/client-activate`, sign-out paths), leave them.
- **Styling:** TailwindCSS v4 (`@tailwindcss/postcss`), Lucide React v1.16
- **Fonts:** loaded in `src/app/layout.tsx` via `next/font/google`, exposed as `@theme` vars in `globals.css` — `--font-sans` = **Onest** (UI/body), `--font-mono` = **JetBrains Mono** (code), `--font-serif` = **Fraunces** (display/headings, normal+italic; used as `font-serif italic` on landing accents). Underlying CSS vars: `--font-onest`/`--font-jetbrains-mono`/`--font-fraunces`.
- **Database:** SQLite local (`file:local.db`) via `@libsql/client` v0.17; Drizzle ORM + Cloudinary (image uploads, `POST /api/upload`, env: CLOUDINARY_CLOUD_NAME/API_KEY/API_SECRET) v0.45
- **Auth:** Auth.js v5 beta (`next-auth@^5.0.0-beta.31`) + `@auth/drizzle-adapter`; bcryptjs v3
- **i18n:** next-intl v4 (App Router native); `localePrefix: 'never'`; 8 locales (en/tr/hi/es/fr/de/zh/ru)
- **Editor:** Tiptap v3 (StarterKit, Markdown, TaskList, Table, Suggestion, BubbleMenu, Placeholder)
- **State/Cache:** TanStack Query v5 (staleTime 60s, gcTime 5min, no window-focus refetch)
- **Analytics/telemetry:** PostHog (client + server, EU host) and `@vercel/analytics` v2
- **Hosting region (2026-09-29, R2):** Vercel functions pinned to `dub1` (`vercel.json` → `regions`), colocated with prod Turso `aws-eu-west-1`; the default `iad1` put a transatlantic round trip on every query. Move both together.
- **Migration:** `drizzle-kit generate` → `npx tsx src/db/migrate.ts` (custom runner)
- **Knowledge map (P12, 2026-09-24):** `sigma` ^3.0.3 (WebGL renderer), `graphology` ^0.26 (+ dev `graphology-types`), `graphology-layout-forceatlas2` ^0.10.1 (web-worker layout), `graphology-communities-louvain` ^2.0.2, `d3-hierarchy` ^3.1.2 (+ dev `@types/d3-hierarchy`). Loaded only through `next/dynamic` from `src/components/features/graph/`. Not used: `@react-sigma/core` (thin own wrapper), sigma v4 beta. No charting dependency elsewhere (dashboards draw inline SVG).

## Version Pins That Matter
- `next-auth` is **beta** — API differs from stable v4
- `next-intl` is **v4** — App Router native API, not the v3 Pages Router pattern
- Tiptap is **v3** — `@tiptap/markdown` v3 API, `renderMarkdown` is a direct extension field
- TailwindCSS is **v4** — config via `@theme` in `globals.css`, not `tailwind.config.js`
- Next.js is **16.x** — may have breaking changes vs training data; check `node_modules/next/dist/docs/`
