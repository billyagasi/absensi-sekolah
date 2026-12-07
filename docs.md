# TECH_STACK_AND_RULES.md — Arsitektur Ringan & Aturan Pengembangan

## 1. Spesifikasi Tech Stack (100% Cloudflare Free Tier)

| Lapisan | Teknologi | Alasan Pemilihan (Low-Bandwidth & Free Tier) |
| :--- | :--- | :--- |
| **Bahasa Pemrograman** | **TypeScript** | *Type-safety* penuh antara skema SQL D1, API Hono, dan IndexedDB tanpa *runtime overhead*. |
| **Frontend Framework** | **Preact** (`~3 KB`) + **Vite** | Jauh lebih ringan dari React/Next.js; terbuka instan di jaringan 2G/Edge dan HP spesifikasi rendah. |
| **Styling UI** | **Tailwind CSS v4** (`@tailwindcss/vite`) | Hanya meng-compile class CSS yang dipakai; mendukung aturan `@media print` untuk cetak kartu QR A4. |
| **Offline Database** | **Dexie.js** (IndexedDB Wrapper) | Menyimpan ribuan data siswa & antrean absen lokal di browser dengan pencarian indeks `< 10ms`. |
| **PWA & Caching** | **vite-plugin-pwa** (Workbox `generateSW`) | Meng-cache seluruh aset HTML, JS, CSS, dan ikon agar aplikasi tetap terbuka saat internet mati total. |
| **QR Scanner & Generator** | `html5-qrcode` + `qrcode` | `html5-qrcode` di-*lazy-load* hanya saat kamera dibuka; `qrcode` merender QR ringan di browser. |
| **Backend Runtime** | **Cloudflare Pages Functions (Workers)** | *Zero cold start*, deployment terpadu satu repositori dengan frontend statis. |
| **Backend Framework** | **Hono** (`hono`, `hono/jwt`) | Router ultra-ringan (`~14 KB`), native Web Standard API, ideal untuk batas CPU `10ms` Workers. |
| **Cloud Database** | **Cloudflare D1 (SQLite)** + **Raw SQL** | Tanpa ORM berat (seperti Prisma/Drizzle) untuk menjaga ukuran *worker bundle* minimal dan CPU `< 3ms`. |

---

## 2. Batasan Kuota Infrastruktur & Target Performa

Coding agent **WAJIB** mematuhi batasan teknis berikut agar aplikasi tidak pernah mengalami *CPU Time Limit Exceeded* atau kehabisan kuota gratis harian:

1. **Batas CPU Cloudflare Workers Free Tier (`10ms` per request):**
   - **DILARANG** meng-install library berat di sisi backend (`functions/`), seperti `xlsx`, `exceljs`, `pdfkit`, `bcrypt`, atau `moment`.
   - **WAJIB** menggunakan **Web Crypto API** bawaan runtime (`crypto.subtle.digest('SHA-256', ...)`) untuk hashing password.
   - **WAJIB** melakukan konversi/generate file `.csv` dan gambar QR Code **di sisi browser (Frontend)**, bukan di server.
2. **Batas Kuota Cloudflare D1 Free Tier (`5 juta rows read/hari`, `100 ribu rows written/hari`):**
   - **WAJIB** menggunakan `env.DB.batch([...])` untuk setiap operasi penulisan lebih dari 1 baris (seperti `/sync`, `/members` bulk import, dan `/generate-alpha`). Dilarang melakukan `await db.prepare().run()` di dalam *loop* `for`.
   - **WAJIB** menyertakan *Composite Index* `(school_id, date, member_id)` pada tabel `attendances` dan `(school_id, member_type, class_name)` pada tabel `members` agar query rekap tidak melakukan *full-table scan*.
3. **Target Ukuran Bundle & Efisiensi Perangkat Sekolah:**
   - Ukuran bundle awal frontend (JS + CSS utama) maksimal **`< 70 KB` gzipped**.
   - Konfigurasi kamera scanner wajib menggunakan `fps: 10` dan `qrbox: { width: 220, height: 220 }` agar baterai HP sekolah tidak cepat habis dan perangkat tidak panas.

---

## 3. Aturan Keamanan & Multi-Tenancy (Strict Rules)

1. **Isolasi Data Antar Sekolah (`school_id`):**
   - Frontend **TIDAK PERNAH** dipercaya untuk mengirim `school_id` sebagai penentu kepemilikan data.
   - Seluruh endpoint di bawah `/api/protected/*` **WAJIB** mengekstrak `school_id` dan `role` dari payload JWT yang telah diverifikasi signature-nya.
   - Setiap query SQL wajib mengikat `school_id` dari JWT pada klausa `WHERE` atau `VALUES`.
2. **Otorisasi Peran (`Role Guard`):**
   - Endpoint administratif (`/members`, `/rules`, `/attendance/manual`, `/admin/generate-alpha`, `/recap`) **WAJIB** menolak request dengan HTTP `403 Forbidden` jika `role !== 'admin'`.
   - Akun dengan `role === 'scanner'` hanya diizinkan mengakses `/bootstrap` dan `/sync`.
3. **Payload QR Code Sederhana:**
   - Isi data di dalam QR Code hanya berupa string `identifier` (NISN/NIP, contoh: `1001`) tanpa URL atau JSON panjang, sehingga modul QR tetap besar dan dapat dipindai dalam waktu `< 0.2 detik`.

---

## 4. Aturan Konsistensi Data & Zona Waktu

1. **Standar Zona Waktu (`Asia/Jakarta` / WIB / `UTC+7`):**
   - Karena server Cloudflare berjalan di UTC, seluruh kalkulasi tanggal hari ini (`YYYY-MM-DD`), jam masuk (`HH:mm:ss`), dan perbandingan keterlambatan di frontend maupun backend **WAJIB** dikonversi secara eksplisit ke `UTC+7` (`Asia/Jakarta`).
2. **Aturan Upsert Sinkronisasi (`Idempotency`):**
   - Karena jaringan tidak stabil dapat menyebabkan *retry* pengiriman batch yang sama, endpoint `POST /api/protected/sync` harus bersifat **idempoten** menggunakan `UNIQUE(school_id, member_id, date)` dan `ON CONFLICT DO UPDATE`.
   - Saat sinkronisasi `check_out_at`, query SQL harus menggunakan `COALESCE(attendances.check_in_at, excluded.check_in_at)` agar data jam masuk dan status keterlambatan pagi hari tidak tertimpa menjadi `NULL`.

## 5. Untuk UI gunakan anti-slop kemudian buatkan good and simple experience untuk sekolah saat scan dan admin TU rekap absensi