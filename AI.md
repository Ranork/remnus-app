# AI Project Guide

Last verified: 2026-12-16

## Language

- Kullanıcıyla Türkçe iletişim kur. Kod, sembol, dosya adı ve commit mesajları İngilizce kalabilir.
- Mevcut kod ve dokümantasyon stilini koru; yeni bir stil dayatma.

## Source of truth

- Çalışan kod, schema, manifest ve güncel Git durumu her zaman son gerçektir.
- `AI.md`, Claude Code ve Codex için canonical ortak çalışma rehberidir.
- `AGENTS.md`, ayrıntılı ürün/source map ve projeye özel zorunlu kuralları taşır. Yapısal değişikliklerde güncellenmeli ve Serena ile senkron tutulmalıdır.
- `.serena/memories/`, kalıcı ve ayrıntılı proje bilgisidir. `mem:core` keşif girişidir.
- `.ai/CURRENT_TASK.md`, yalnızca aktif ve geçici görev durumudur; working tree'ye özeldir ve Git tarafından izlenmez.
- `.ai/CURRENT_TASK.template.md`, yeni clone/worktree'lerde yerel görev dosyasını başlatmak için izlenen nötr şablondur.
- `.ai/HANDOFF.generated.md`, mekanik Git snapshot'ıdır; sohbet özeti veya doğruluk kaynağı değildir.
- Kaynaklar çelişirse kod/Git gerçeğini esas al, sonra stale rehberi düzelt.

## Before starting a coding task

Basit typo, format veya salt soru-cevap işleri dışında:

1. `.ai/CURRENT_TASK.md` varsa oku; yoksa `.ai/CURRENT_TASK.template.md` dosyasını kopyalayarak yerel dosyayı oluştur.
2. Branch, HEAD, `git status --short` ve ilgili diff'i kontrol et.
3. Kullanıcının mevcut değişikliklerini kendi çalışman kabul etme; koru ve çakışma varsa bildir.
4. Serena kullanılabiliyorsa gerekli manual/activation akışını uygula, `list_memories` çağır ve yalnızca ilgili memory'leri oku.
5. Önce `mem:core`; göreve göre `mem:conventions`, `mem:tech_stack`, `mem:suggested_commands` ve `mem:task_completion` kullan.
6. Work Plan görevi varsa `remnus-mcp` ile dar `fields` projection kullan; tek görev gövdesini `get_page` ile oku, durumunu başlangıçta `In Progress` yap. Araç yoksa bunu açıkça raporla.
7. Next.js davranışı değişecekse kod yazmadan önce `node_modules/next/dist/docs/` altındaki ilgili güncel rehberi oku.

## During implementation

- Aynı working tree üzerinde yalnızca bir coding agent implementasyon yapsın. Diğer ajanlar yalnızca araştırma/review yapabilir; paralel edit için ayrı worktree ve branch gerekir.
- Kapsamı kullanıcının isteğiyle sınırlı tut; küçük, geri alınabilir ve doğrudan gerekli değişiklikleri tamamla.
- Büyük kaynak dosyalarında önce Serena symbol overview/search, sonra hedefli symbol body kullan.
- Formatter, hook veya senkronizasyon aracı dosyayı değiştirebiliyorsa sonraki editten önce dosyayı yeniden oku.
- Kullanıcı değişikliğiyle çakışan dosyayı körlemesine ezme.

## After a meaningful change

1. En dar ilgili doğrulamaları çalıştır.
2. **Kullanıcının fark edeceği bir değişiklik yaptıysan `src/lib/changelog.ts` dosyasına kayıt ekle** — kullanıcı ayrıca istemese bile, aynı değişiklikle birlikte. Kuralların tamamı: `## Changelog / What's New`.
3. Aktif görev sürüyorsa yerel `.ai/CURRENT_TASK.md` alanlarını güncelle; bittiyse durumu doğru biçimde kapat. Bu dosyayı stage veya commit etme.
4. Kalıcı proje bilgisi değiştiyse ilgili Serena memory'sini düzelt; stale bilgiyi yalnızca ekleme yaparak bırakma.
5. Kritik ortak akış değiştiyse `AI.md`; yapısal ürün haritası değiştiyse `AGENTS.md` güncelle.
6. `AGENTS.md` değiştiyse Serena'yı `remnus-app` için aktive et, memory listesini kontrol et ve özellikle `core`/`conventions` ile senkronla.
7. `scripts/ai/update-handoff.ps1` çalıştır.
8. Work Plan görevi tamamlandıysa sonucu, değişen dosyaları ve doğrulamaları görev gövdesine yazıp durumu `Done` yap.

## Changelog / What's New

Uygulama içi Yenilikler paneli (`src/components/features/WhatsNewButton.tsx`) tek bir
kaynaktan beslenir: `src/lib/changelog.ts`. Sürüm notu, özelliği getiren değişikliğin
parçasıdır — ayrı bir CMS, admin ekranı veya veritabanı tablosu yoktur.

**Ne zaman yazılır:** Kullanıcının fark edeceği her değişiklikten sonra, kullanıcı istemese
bile, aynı değişiklikle birlikte. Yeni özellik, davranış değişikliği, görünür hız/kullanım
iyileştirmesi ve kullanıcının karşılaştığı hata düzeltmeleri yazılır.

**Ne zaman yazılmaz:** Refactor, iç script, test, bağımlılık yükseltmesi, yalnızca
dokümantasyon değişikliği, admin-only iş akışları — müşterinin asla fark etmeyeceği hiçbir
şey.

**Nasıl yazılır:**

- `summary` tam olarak **bir cümle**. Paragraf, madde listesi veya ikinci cümle yok.
- Müşteri dili kullan: kullanıcının artık ne yapabildiğini söyle; hangi tablo, bileşen veya
  endpoint'in değiştiğini asla söyleme. Teknik terim gerekiyorsa cümle yanlış yazılmıştır.
- Küçük bir değişiklik bile okumaya değecek şekilde yazılır; "ufak düzeltmeler" gibi
  içi boş kayıt eklenmez.
- Yeni kayıt dizinin **başına** eklenir; `id` biçimi `YYYY-MM-DD-kebab-konu` ve yayınlandıktan
  sonra asla değiştirilmez (okundu bilgisi bu id'yi saklar).
- 8 locale de zorunludur — `Record<Locale, string>` tipi eksik locale'de `tsc`'yi hata verdirir.
- `category`: `new` (yeni özellik), `improved` (mevcut bir şey daha iyi), `fixed` (bozuk olan
  düzeldi).

## Agent handoff protocol

- Handoff'ta goal, scope, completed, changed files, decisions, verification, remaining work, known issues ve next exact step alanlarını güncel tut.
- Yeni ajan önce `AI.md`, varsa yerel `.ai/CURRENT_TASK.md`, Git durumu ve ilgili Serena memory'lerini karşılaştırır.
- Önceki ajanın anlatımını kod ve diff ile doğrulamadan source of truth sayma.
- `.ai/HANDOFF.generated.md` yalnızca branch/HEAD/status/diff stat gibi mekanik metadata içerir ve Git tarafından izlenmez.

## Verification order

1. Hedefli lint ve gerekiyorsa TypeScript kontrolü: `npm run lint -- <paths>`, `npx tsc --noEmit`.
2. İlgili unit/integration testi. Bu repoda şu anda genel bir test runner/script yoktur; test varmış gibi davranma.
3. Gerekiyorsa dev server ile çalışma kontrolü.
4. UI işi varsa Playwright veya görsel kontrol.
5. Full build yalnızca iş bitiminde build davranışı değiştiyse, release öncesinde veya kullanıcı açıkça isterse çalıştır.

Onboarding sırasında full build, tüm test suite'i veya dev server çalıştırma.

## Safety rules

- Secret, token, kullanıcı verisi veya gerçek environment değeri okuma, yazma ya da rapora kopyalama; yalnızca variable adını kullan.
- Dosya silme, force push, reset, clean, history rewrite ve geri döndürülemez işlemler için açık onay al.
- Kullanıcı istemedikçe commit veya push yapma.
- Paket kurma veya sürüm yükseltme yapma.
- Production Turso/Stripe/SES/Cloudinary gibi dış sistemlerde yazma işlemini görev açıkça gerektirmiyorsa çalıştırma.
- Windows PowerShell 5.1, UTF-8, Türkçe karakterli yollar ve olası file lock durumlarıyla uyumlu komutlar kullan.

## Project overview

Remnus, insan ve AI ajanlarının Model Context Protocol (MCP) etrafında eşit vatandaşlar olarak birlikte çalıştığı bir Human-Agent Collaborative Workspace ürünüdür (bkz. `docs/WHAT_IS_REMNUS.md`) — bir Notion alternatifi değildir. Standalone markdown sayfaları ve dinamik kolonlu database'ler aynı sidebar ağacında yaşar; her database satırı aynı zamanda içerik taşıyan bir sayfadır. Web, Tauri masaüstü, Capacitor mobil ve PWA istemcileri cloud-first olarak aynı Remnus web uygulamasını kullanır. Remote MCP/OAuth yüzeyi AI ajanlarına workspace okuma-yazma yeteneği verir.

OKF v0.2 dışa/içe aktarım adaptörüdür; kanonik bilgi modeli SQLite/Turso'daki `knowledge_metadata` + içerik hash'ine bağlı `knowledge_reviews` tablosudur. Context Pack v2 (`prepare_context`) BM25, metaveri ve link graph ile görev bağlamı üretir. Workspace politikası Manual/Smart/Strict'tir: Smart anlamlı çok-sayfalı işler için otomatik MCP yönlendirmesi verir; Strict ayrıca Remnus MCP mutasyonlarında aynı ajan için güncel `contextRunId` zorlar. Bu kapı yerel dosya/shell/Git işlemlerini kontrol etmez ve auth/destructive confirmation yerine geçmez.

Repository monorepo değildir. Ana npm uygulamasına ek olarak dağıtım için paketlenen bağımsız `mcpb/server` yardımcı paketi bulunur.

## Architecture summary

- Next.js 16.4.6 App Router, React 19.2, strict TypeScript 5; ana route'lar `src/app/[locale]/` altındadır.
- next-intl v4, `localePrefix: 'never'`; locale cookie/header/fallback ile çözülür.
- Auth.js v5 config'i edge-safe `src/auth.config.ts` ve DB kullanan `src/auth.ts` olarak ayrıdır.
- SQLite/Turso + Drizzle ORM; dinamik database property'leri EAV yerine JSON kolonlarında tutulur.
- Server actions `src/lib/actions/`, cookie-free servis katmanı `src/lib/services/`, HTTP yüzeyleri `src/app/api/` altındadır.
- Client cache/mutation akışlarında TanStack Query; rich text/markdown editöründe Tiptap v3 kullanılır.
- Entegrasyonlar: Cloudinary, Stripe, PostHog, AWS SES, GitHub/Google OAuth, remote MCP OAuth 2.1.
- Dağıtım: Vercel web + cron, Docker self-host, Tauri GitHub Actions release, Capacitor native shells.

## Repository map

- `src/app/`: layouts, pages, API routes, global styles ve proxy girişleri.
- `src/components/`: feature, editor, database, marketing ve provider bileşenleri.
- `src/lib/actions/`: session-aware server actions.
- `src/lib/services/`: workspace, knowledge/context, billing, asset, page-link ve recurrence domain servisleri.
- `src/lib/recurrence/`: takvim tekrarlama kural modeli (RFC 5545 alt kümesi, JSON) ve genişletme motoru.
- `src/lib/changelog.ts`: uygulama içi Yenilikler panelinin tek kaynağı.
- `src/db/`: schema, custom migration runner, apply/backfill scriptleri ve migration'lar.
- `messages/`: 8 locale JSON dosyası; `en.json` source of truth.
- `docs/`: public Wiki/Docs uzun-form içerikleri.
- `src-tauri/`, `android/`: masaüstü ve mobil shell'ler.
- `mcpb/`: Claude Desktop remote-MCP proxy bundle'ı.
- `cli/`: npm'e `remnus` olarak yayınlanan bağımsız kurulum CLI'ı (`npx remnus init`); bir proje dizinini bir workspace'e bağlar. Ayrıntı: `AGENTS.md` → **Project Install**.
- `skills/remnus/`: Remnus MCP kullanım skill'i.
- `.serena/memories/`: kalıcı ajan bilgisi; `.ai/`: görev/handoff durumu.

## Critical conventions

- Kullanıcıya görünen tüm uygulama metni next-intl üzerinden gelir. Yeni key'i 8 dosyaya (`en`, `tr`, `hi`, `es`, `fr`, `de`, `zh`, `ru`) ekle; 44 namespace vardır (arşivlenen `/landing-next` taslağının `LandingNext`'i yalnız `en`/`tr`de — diğer diller İngilizceye düşer; sitenin metni `Site`, 8 dilde). Kullanıcı adına yazılan içerik de (şablonlar, stok veritabanı, örnek çalışma alanı, "Başlıksız" adlar) isteğin dilinde doğar: kelimeler `src/lib/starterContent/<templates|sample>/<locale>.ts`, dil `getRequestLocale()` (`/api/*` ve Auth.js olaylarında `getLocale()` hep `en` döner); MCP varsayılanları İngilizce kalır. Ayrıntı: `AGENTS.md` → i18n.
- Client'ta `useTranslations`, server component/action'da `getTranslations`; tarih locale'ini hardcode etme. İstemciye tüm katalog gitmez: kök layout yalnız `root` namespace'lerini, rota kapsamları `<ClientMessages scope>` ile kendilerininkini gönderir (V2 R9.1). Yeni bir client namespace'i ya da public rota ekledikten sonra `npm run test:i18n-client -- --write`; kontrol eksik kapsamı yakalar. Ayrıntı: `AGENTS.md` → i18n.
- Bağlantılar `@/components/ui/link` ile (niyetle prefetch; `next/link` ESLint'te yasak, V2 R9.4).
- Server action/component'ta doğrudan `auth()` çağırma; `src/lib/auth/session.ts` içindeki `getCurrentUser()` kullan.
- Proje pencereleri workspace'e kilitli oturum kullanır ve kilit **varsayılan-ret**tir: `auth()` kilitli oturumu çıkış yapmış sayar, `getCurrentUser()` hata fırlatır. Bir action yalnızca workspace içeriğiyse `getCurrentUserAllowingWorkspaceLock()` kullanıp çözdüğü workspace için `assertWorkspaceLockAllows()` çağırmalıdır (admin kısayolundan önce). Ayrıntı: `AGENTS.md` → **Project Install** §4.
- Workspace/database erişiminde sırasıyla `assertWorkspaceAccess` veya `assertDatabaseAccess` uygula ve ihtiyacı adlandır (`src/lib/auth/workspaceRole.ts`): içerik yazan her action `'edit'` (viewer reddedilir), workspace'i yeniden adlandıran/ikonunu değiştiren/silen action `'own'` (yalnız sahip) geçer; okuma varsayılan `'read'`. İstemcide aynı kural `useCanEdit(workspaceId)` (`WorkspaceRoleContext`) ile salt-okunur arayüzü sürer. `npm run test:item-duplicate` yazma action'larının rol adlandırdığını statik olarak denetler. Ayrıntı: `AGENTS.md` → **Workspace roles**.
- Yeni UI `src/components/ui/` (shadcn/ui + Base UI) primitiflerini kullanır: native `<select>` yok (`SimpleSelect`), async butonlarda `Button loading`, async `ConfirmDialog`; Tooltip, Badge, Tabs, Card, EmptyState, Kbd, Input, Checkbox, Sheet, SegmentedControl, RadioCards de orada (özel onay kutusu çizme). Her modal `ui/dialog.tsx` ailesidir (`size` sm/md/lg/full, kaydırılan içerik `DialogBody`, mobilde alttan açılır; elle `fixed inset-0` katman yok), ayarlar `ui/settings.tsx`, bildirimler `toast()` (`ui/toast.tsx`). Ayrıntı: `AGENTS.md` → **Dialogs, settings and notices**. Giriş/kurulum/onay ekranları `features/auth/AuthScreen.tsx` ile kurulur (masa + tek `Card`); ayrıntı `AGENTS.md` → **Sign-in, setup and onboarding**. shadcn'in kendi token sınıfları (`bg-popover`, `bg-accent`…) tanımlı değil: rol tokenlarını kullan (`bg-float`, `bg-hover`, `text-fg-3`…); yeni bir token eklersen `src/lib/cn.ts` içindeki tailwind-merge listesine de ekle.
- Tasarım dili (V2 R8, "Ortak Masa, tek renk"): masa (`bg-desk`, kenar çubuğu) üstünde tek bir kâğıt (`bg-sheet`, `rounded-surface`, `shadow-sheet`); kabuk tek renk, birincil eylem mürekkep (`bg-ink text-ink-fg`), tek vurgu sarı `signal` (canlı/etkin/seçim/odak; açık temada dolgu, yazı `text-signal-text`). Köşe ölçeği 4/6/8/12 (`rounded-control` 8, `rounded-surface` 12), gölge yalnız `shadow-lift/sheet/float/modal`. Büyük harfli etiket, orta noktayla meta birleştirme, 11 px altı yazı ve döngüsel nabız animasyonu yok; mavi yalnız veri/kullanıcı rengi. Rehber `.ai/R8_DESIGN_DIRECTIONS.html`, ayrıntı `AGENTS.md` → **UI & Design Aesthetics**.
- Yapısal sidebar mutasyonları dışında content editlerinde `revalidatePath('/')` kullanma; optimistic client akışını koru.
- `workspace_items`, `standalone_pages`, `databases`, `pages` insertlerinde `createdAt`/`updatedAt` değerlerini açıkça `new Date()` ile yaz.
- Content write/delete yollarında `syncPageLinks`, `removeOutgoingPageLinks` ve tombstone yan etkilerini koru; `seed.ts` doğrudan DB yazdığı için ayrıca kontrol edilmelidir. Çöp kutusuna silme başka sayfanın içeriğini değiştirmez: silinen öğeye giden linkler kalır (editör soluk gösterir) ve `purgeReferencesTo` + `removePageLinksFor` yalnızca çöp kopyası kalıcı olarak gidince (`releaseTrashedReferences`) ya da çöp kopyası yazmayan bir silmede çalışır. Ayrıntı: `AGENTS.md` → **Trash & Version History**.
- Workspace'in ana panosu `workspaces.home_dashboard_item_id` (FK değil): her zaman `HOME_DASHBOARD_SQL` / `getHomeDashboardItemId` ile oku; ham sütunu okuma. Sidebar'da hesap düzeyi girişler `AccountMenu` içindedir. Ayrıntı: `AGENTS.md` → **Sidebar layout, account menu and home dashboard**.
- Bütün bir workspace yalnızca `deleteWorkspaceData` (`src/lib/services/workspaceDeletion.ts`) ile silinir; çıplak `db.delete(workspaces)` database'leri, satırları ve yorumları geride bırakır (`databases.item_id` SET NULL). Ayrıntı: `AGENTS.md` → **Deleting a whole workspace**.
- Tekrarlayan takvim kartlarında iki değişmez korunmalı: geçmiş occurrence'lar asla yeniden yazılmaz (kural değişimi seriyi böler, mutasyon yapmaz) ve içi doldurulmuş occurrence silinmez, seriden koparılıp yerinde bırakılır. Ayrıntı: `AGENTS.md` → **Recurring Calendar Cards**.
- MCP write tool'ları write scope doğrulaması yapmalı; audit logging ana cevabı bozmayan best-effort kalmalıdır.
- Ajan token'ı sahibinin üyeliğini aşamaz: MCP her istekte token sahibinin üyeliğini ve rolünü yeniden okur (`src/lib/services/agentAccess.ts`). Üye değilse 401 döner, viewer'a `read` verilir. Üye çıkaran ya da rolü viewer yapan yeni bir yol `revokeAgentAccess` / `restrictAgentAccessToRead` çağırmalıdır; hesap silen bir yol da `created_by`'ı boşaltmadan önce `revokeAllAgentAccessOf` çağırmalıdır. Ayrıntı: `AGENTS.md` → **Project Install** §1.
- `search_docs`/`search_fts` (arama indeksi, migration `0052`) yalnızca `search_*` trigger'larıyla yazılır; uygulama kodu bu tablolara yazmaz. `workspace_items`, `standalone_pages`, `pages`, `databases` veya `workspaces` tablosunu yeniden kuran bir migration trigger'larını düşürür: sonrasında `apply-0052-search-index.ts` yeniden çalıştırılmalı (`npm run db:drift` eksik trigger'ı raporlar). Aynısı canlılık sinyalinin içerik saati için geçerli: `standalone_pages`, `databases`, `pages` veya `workspaces`'ı yeniden kuran migration `content_clock_*` trigger'larını düşürür → `apply-0056-content-clock.ts` (V2 R9.8). `workspaces.content_updated_at`'i uygulama kodu yazmaz.
- Public/cookie-less asset ve API istisnaları `proxy.ts` ile `auth.config.ts` içinde birlikte korunmalıdır.
- Soft navigation hedefi (`router.push`, `<Link>`, server action `redirect()`) olan yönlendirme rotası route handler olamaz: URL eski yerde kalır ve sayfadaki tüm server action'lar GET-only handler'a POST edip 405 alır. `/app` bu yüzden redirect eden server-component sayfasıdır; `/w/[id]` cookie yazdığı için route handler'dır ve yalnız hard navigation ile açılır (V2 R9 canlı smoke'unda bulundu, `8f8ea3c`). Böyle bir değişikliği deploy sonrası demo girişiyle doğrula. Ayrıntı: `AGENTS.md` → Performance Rules → **App load and the client**.
- Temel güvenlik başlıkları `next.config.ts` → `headers()` içinde tüm rotalara uygulanır (R10): `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: SAMEORIGIN`, `Content-Security-Policy: frame-ancestors 'self'`. Bunları kaldırma. frame-ancestors/XFO yalnız frame'lenen sayfaya uygulanır (Tauri top-level yükler → etkilenmez); cross-origin iframe gömme gereken bir yüzey çıkarsa o yola özel gevşet. HSTS'i Vercel veriyor (`max-age=63072000`, 2026-12-04 teyit); tam CSP bilinçli eklenmedi (nonce'suz `script-src` olmaz, nonce her sayfayı dinamik yapar). Kimlikle aranan bir kayıtta "yok" ile "başka workspace'te" aynı hatayı döner (`NOT_FOUND_OR_DENIED`, R10.4); anonim uçların IP sınırları tek yardımcıdan gelir (`src/lib/server/rateLimit.ts`, R10.5). Ayrıntı: `AGENTS.md` → **Rate limits**.
- Takvim hatırlatmaları (migration `0057`) kişiye özel kuraldır, database şemasının parçası değildir; tarih değerleri saat dilimi taşımaz, sunucu kuraldaki IANA zone ile hesaplar. Web Push için tek service worker `public/remnus-sw.js`tir (prod'da next-pwa/Workbox worker'ı yoktur, next-pwa `register: false`); masaüstü `/api/reminders/due`'yu yoklar. `/api/cron/reminders` birkaç dakikada bir çalışmalıdır. Env adları: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `CRON_SECRET`. Ayrıntı: `AGENTS.md` → **Reminders and notifications**.
- Masaüstü widget'ları (`src-tauri/src/widgets.rs`, `/widget/[widgetId]`) ayrı Tauri pencereleridir: uygulama olayları artık `emit_to("main", …)` ile yalnız ana pencereye gider, her webview aynı `WEBVIEW_BROWSER_ARGS` ile kurulur, widget içindeki içerik bileşenleri uygulama sayfasına `router.push` yerine `useOpenAppPage()` ile gider (tam sayfa ana pencerede açılır). `tauri-plugin-autostart` `~2.5.1`'de tutulur (2.6+ tauri ^2.12 ister). Ayrıntı: `AGENTS.md` → Tauri → **Desktop widgets**.
- Proje kurulumu workspace-pinned MCP adresine (`/api/mcp/w/<workspaceId>`) dayanır: paylaşılan `/api/mcp` davranışı dondurulmuştur, workspace uyuşmazlığı 401 değil **403** döner ve RFC 9728 metadata hem bare hem path-scoped adresten servis edilmelidir. Ayrıntı: `AGENTS.md` → **Project Install**.

## Critical commands

```powershell
npm ci
npm run dev
npm run lint
npx tsc --noEmit
npm run test:recurrence
npm run db:migrate
npx drizzle-kit generate
npm run tauri:dev
npm run cap:sync
npm run mcpb:build
```

- `npm run build`, migration apply/backfill ve deployment komutları yan etkileri nedeniyle yalnızca ilgili görevde çalıştırılır.
- Migration komutundan önce `AGENTS.md` içindeki güncel migration notunu ve hedef database'i doğrula.

## Critical gotchas

- Next.js 16 eğitim verisinden farklı olabilir; local Next docs okunmadan API/route convention varsayma.
- SQLite `DEFAULT CURRENT_TIMESTAMP`, timestamp-mode Drizzle kolonlarına TEXT yazar; legacy satırlarda `Invalid Date` ve aggregate type-order sorunları vardır.
- SQLite tek yazar kabul eder ve Turso ikinci yazmayı her zaman sıraya almaz: aynı işlemin iki yazmasını `Promise.all` ile yan yana gönderme (biri `SQLITE_BUSY` ile düşer), tek `db.batch` yap. Turso istemcisi kilidi 5 sn'ye kadar bekler (`src/db/busyRetry.ts`). Ayrıntı: `AGENTS.md` → **MCP write path**.
- Birçok yeni migration `_journal.json` dışında manuel apply scripti kullanır. Düz `npx tsx` komutu production Turso'yu hedefleyebilir; hedefi açıkça doğrula.
- ESM import hoisting nedeniyle `dotenv.config()` DB importundan sonra çalışamaz; DB scriptlerinde ilk import olarak `dotenv/config` kullan.
- PWA asset'leri ve bazı public endpoint'ler cookie olmadan çağrılır; matcher/auth whitelist eşleşmezse login redirect'i özelliği kırar.
- Yerel `next build`, `.env` içindeki PostHog kişisel anahtarını yükler; source-map upload yalnız `VERCEL=1` veya açık `POSTHOG_SOURCEMAPS_UPLOAD=true` ile etkinleşmelidir. Credentials-only gate production PostHog'a beklenmedik yerel yazma yapar.
- Vercel fonksiyonları `dub1`'de (`vercel.json` → `regions`), prod Turso `aws-eu-west-1` ile aynı yerde. Biri taşınırsa diğeri de taşınmalı; aksi halde her DB sorgusu okyanus aşırı round-trip öder.
- `AGENTS.md` çok büyüktür ve Codex project-doc byte limitine takılabilir; dosyanın başındaki adapter her oturumda `AI.md` okumayı zorunlu kılar.
- OneDrive/Google Drive ve Windows file lock/encoding davranışları nedeniyle edit sonrası dosyayı yeniden doğrula.
- (V2 R9) Server action'lar sayfa başına sırayla çalışır: mount'ta yeni okuma action'ı ekleme, `getSidebarStatus` / `getPagePanels`'i genişlet. Tıkla-aç UI'yı uygulama kabuğunun ilk yüküne statik import etme; `next/dynamic`/`React.lazy` yerine `src/lib/lazyComponent.tsx` (Suspense ~300 ms gösterim gecikmesi). Ayrıntı: `AGENTS.md` → Performance Rules → **App load and the client**.

## Detailed project knowledge

Serena'da `mem:core` genel source map'tir. Kodlama kuralları ve gotcha'lar için `mem:conventions`, doğrulanmış sürümler için `mem:tech_stack`, komutlar için `mem:suggested_commands`, bitirme akışı için `mem:task_completion`, memory düzeni için `mem:memory_maintenance` kullan.

## Active work

Aktif görevi ve exact next step'i varsa yerel `.ai/CURRENT_TASK.md` içinden al; dosya yoksa `.ai/CURRENT_TASK.template.md` şablonundan oluştur. Mekanik Git snapshot'ı gerektiğinde `scripts/ai/update-handoff.ps1` ile yenile.
