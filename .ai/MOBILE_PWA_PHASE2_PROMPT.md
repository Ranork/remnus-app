# Mobil PWA — Aşama 2 promptu (2026-12-02)

Yeni bir Claude Code oturumunda (remnus-app) aşağıdaki bloğu olduğu gibi yapıştır.

---

Görev: Remnus mobil PWA Aşama 2'yi uygula. Aşama 1 denetimi 2026-12-02'de bitti; aşağıdaki kararların hepsi onaylandı, tekrar sorma. Eksik bırakma, herkesin kullandığı bir uygulama.

**Önce oku:** `AI.md`, `.ai/CURRENT_TASK.md`, `.playwright-mcp/mobile-audit/AUDIT.md` (F1–F13 sürtünme listesi; ekran görüntüleri `shots/`), Serena `core` + `conventions`. Denetim betikleri `.playwright-mcp/mobile-audit/lib.cjs` + `audit.cjs` (`node audit.cjs <iphone|android> [capture returning share triage table back calendar]`, `NODE_PATH` = npx önbelleğindeki playwright-core); önce/sonra görüntülerini bunlarla al.

**Working tree:** Commit edilmemiş başka bir iş var (MCP sütun varsayılanları: `src/lib/utils/rowDefaults.ts`, `mcp/tools/write.ts`, `services/workspace.ts`, `actions/page.ts`, `DatabaseView.tsx`, `templates.ts`, `changelog.ts`, docs, `test-column-defaults.ts`). Koru, üzerine yazma. Commit/push yok, ben söyleyince.

**Bağlam:** Ekip (Hakan iPhone/Safari, Emir Android/Chrome, Mahper geliştirici değil) AkatronPC workspace'inde CloudGaming için telefondan fikir ve içerik takvimi tutacak. İşler: (1) ana ekrandan en fazla 3 dokunuş / ~5 sn'de fikir yakala, seçili veritabanına satır düşsün; (2) Instagram/TikTok/YouTube linkini paylaş menüsünden kaydet; (3) listeyi gör, satırı aç, oku, yorum yaz, durumu dokunarak değiştir; (4) içerik takvimini gör.

**Onaylanan kararlar:**
1. Hızlı ekleme adresi `/quick-add`.
2. Manifest `start_url` `"/"` → `"/app"` (masaüstüne kurulu PWA da doğrudan uygulamayı açar — onaylı).
3. Manifest dile göre üretilsin: route'tan servis et; `public/manifest.json` silinebilir (onaylı). Yeni yol cookie'siz çağrılır: `proxy.ts` matcher + `auth.config.ts` `isPublicAsset` istisnalarını birlikte güncelle; next-pwa/service worker önbelleğini kontrol et.
4. Telefonda takvim için ajanda/liste görünümü (F11) bu işin parçası, ertelenmez.
5. Doğrulama için WebKit kurulabilir (`npx playwright install webkit`, onaylı).

**Yapılacaklar:**
- **a) `/quick-add`:** Uygulama kabuğu olmadan hafif sayfa; kendi manifesti (`start_url` `/quick-add`, locale'e göre "Hızlı ekle"), `apple-touch-icon`, `appleWebApp` başlığı → iPhone "Ana Ekrana Ekle" ayrı ikon yapar. Tek büyük metin alanı (≥16 px), hedef veritabanı seçici (`SimpleSelect`; son seçim cihazda hatırlansın), Kaydet satır oluşturur (ilk satır başlık, kalan metin/link gövde; varsayılanlar `rowDefaults` ile). Metin asla kaybolmasın: taslak kayıt başarılı olana kadar cihazda (localStorage); bağlantı yok/hata → taslak kalır, `toast`, `online` olunca yeniden dene. Kayıttan sonra alan temizlenir + "Aç" bağlantısı. Viewer kaydedemez (`assertWorkspaceAccess(..., 'edit')`, `getCurrentUser` / workspace kilidi kuralları). Oturum kapalıysa girişe yönlen ve geri dön.
- **b) Android `share_target`:** GET, action `/quick-add`, params `title`/`text`/`url` → hızlı ekle önceden dolu (linki gövdeye/başlığa akıllıca yerleştir). Çıkış yapılmışken paylaşılan içerik girişten sonra korunmalı: `callbackUrl` query'yi taşıyor mu e-posta + OAuth (GitHub/Google) girişte test et; gerekirse yönlendirmeden önce taslağı sakla.
- **c) Android kısayolu:** "Hızlı ekle" → `/quick-add` (eski "New Page" → `/app` yerine), ad locale'e göre.
- **d) Denetim düzeltmeleri** (masaüstü davranışı değişmesin — dokunmatik için `@media (hover: none)` / `(pointer: coarse)`):
  - F1 `start_url`.
  - F5 iOS yakınlaştırma: dokunmatikte input/textarea ≥16 px (`ui/input.tsx`, `PageCommentsPanel`, `PropertyValuePicker` araması, giriş ve ad diyalogları).
  - F6 durum seçicide dokunmatikte `autoFocus` yok (`PropertyValuePicker.tsx` ~212).
  - F7 kart önizlemesi tarih geçmişine girsin; Android geri tuşu önizlemeyi kapatsın, panodan çıkmasın (`DatabaseView` peek).
  - F8 `viewport-fit=cover` + `env(safe-area-inset-*)`: alt menü (`MobileNavWrapper` `fixed bottom-0 h-14`), üst başlık, `statusBarStyle` (`src/app/layout.tsx` viewport, `[locale]/layout.tsx`).
  - F9 yalnız hover'da görünen eylemler dokunmatikte görünür (`CalendarView` gün "+"/daralt, yorum silme).
  - F10 iş yolundaki dokunma hedefleri ≥44 px (peek kapat/tam sayfa/menü, geri linki, özellik satırları, float butonlar, view bar ikonları, ay ileri/geri, çekmece satır eylemleri, görev checkbox).
  - F11 telefonda takvim ajanda görünümü.
  - F12 klavye açıkken alt menü ve float butonlar gizlensin (`visualViewport`).
  - F13 "+" çevrimdışı/başarısızken sessiz kalmasın (`MobileNavWrapper.handleNew` catch + `toast`).

**Kurallar:** 8 locale (`en` source of truth); yeni client namespace/rota sonrası `npm run test:i18n-client -- --write`. `src/components/ui/` primitifleri (`SimpleSelect`, `Button loading`, `toast`, `ui/dialog`), `@/components/ui/link`, `getCurrentUser`, tıkla-aç UI için `lazyComponent`, tasarım dili R8. Yenilikler kaydı (`src/lib/changelog.ts`, tek cümle, müşteri dili, 8 dil). Capacitor/Tauri'ye dokunma, hedef PWA. Canlı DB/dış sisteme yazma yok (`.env` = PROD; dev `.env.local` → local.db; `npm run build` yerine `npx next build`). Manifest route / viewport / metadata için önce `node_modules/next/dist/docs/` ilgili rehberini oku. `AGENTS.md` (PWA bölümü), Serena memory ve gerekirse `AI.md` güncelle.

**Doğrulama:** lint → `tsc` → `test:i18n-client` (+ ilgili testler) → iki ekranda Playwright önce/sonra görüntüleri dört iş için (iPhone 390×844 WebKit, Android 412×915 Chromium; dokunmatik) → en son `npx next build`.

**Rapor (Türkçe):** ne değişti, hangi dosyalar, önce/sonra görüntü yolları ve kısa gerçek telefon test listesi:
- iPhone (Hakan): Safari → Ana Ekrana Ekle (uygulama + Hızlı ekle = 2 ikon), her ikonda giriş, hızlı ekle ≤3 dokunuş, çentik/alt çubuk, alanlarda yakınlaştırma yok, klavye kaydet butonunu kapatmıyor, uçak modunda taslak korunuyor.
- Android (Emir): kurulum, uzun basış kısayolu "Hızlı ekle", Instagram/TikTok/YouTube'dan Paylaş → Remnus, çıkış yapılmışken paylaş → giriş → içerik duruyor mu, geri tuşu önizlemeyi kapatıyor mu, takvim ajanda görünümü.

Bitince `.ai/CURRENT_TASK.md` güncelle, `scripts/ai/update-handoff.ps1` çalıştır.
