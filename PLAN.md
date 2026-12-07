# Rencana implementasi aplikasi absensi sekolah

Rencana ini mengacu pada [alur aplikasi](app_flow.md) dan [spesifikasi teknis](docs.md). Targetnya satu aplikasi multi-sekolah dengan kiosk yang bisa mencatat absensi saat internet putus, panel TU untuk mengelola data dan laporan, serta deployment dari GitHub ke Cloudflare Workers dan D1 Free.

## 1. Alur kerja sekolah

| Alur | Rencana |
| --- | --- |
| Aktivasi sekolah | Pengelola deployment mendaftarkan sekolah dan menerbitkan undangan sekali pakai untuk admin pertama. Admin membuat, menonaktifkan, dan memulihkan akun petugas di sekolahnya. Pendaftaran publik ditutup. |
| Persiapan kiosk | Petugas login online dengan kode sekolah dan username, mengunduh daftar anggota aktif dan aturan yang berlaku, lalu menjalankan pemeriksaan penyimpanan dan aset PWA. Tampilkan waktu terakhir data master diperbarui, status siap offline, dan tombol perbarui. |
| Masuk dan pulang | Kiosk punya mode Masuk dan Pulang yang selalu terlihat. Petugas bisa memakai kamera, pemindai USB, input NISN/NIP, atau pencarian nama. Konfirmasi dengan teks, jam WIB, dan bunyi setelah IndexedDB berhasil menulis. Jika kamera ditolak, input manual tetap tersedia. Pindai ulang dalam 2,5 detik ditahan dan pemindaian berulang menampilkan jam yang sudah tercatat. |
| Sinkronisasi | Saat online, kembali ke tab, atau lewat tombol “Sinkronkan sekarang”, kiosk mengirim maksimal 100 peristiwa per batch. Pemeriksaan setiap 30 detik berjalan ketika tab aktif dan ada antrean, dengan jeda yang meningkat jika gagal. Antarmuka menunjukkan jumlah yang menunggu, gagal, atau memerlukan pengecekan. |
| Data master | TU menambah, mengedit, dan menonaktifkan siswa atau guru. Impor dari data yang ditempel dari Excel atau file CSV menyediakan pratinjau, validasi per baris, dan hasil per batch. NISN/NIP dibaca sebagai teks agar nol di depan tetap ada. Riwayat kelas dan masa aktif dipakai dalam rekap lama. |
| Jadwal dan kartu | TU mengatur batas masuk dan jam pulang per tipe anggota, hari efektif, libur, dan tahun ajaran. Kartu QR dicetak A4 per kelas atau semua guru, berisi nama sekolah, QR, nama anggota, NISN/NIP, gender, dan kelas sesuai spesifikasi. |
| Rekap dan koreksi | TU memfilter tanggal, tipe, dan kelas. Tabel menampilkan status harian, total menit terlambat, persentase kehadiran, dan ringkasan L/P. Koreksi manual mencatat catatan, petugas, dan waktu. Ekspor CSV dibuat di browser dengan cakupan filter yang sama dan perlindungan terhadap formula spreadsheet. |

Kriteria pengalaman pengguna untuk tahap implementasi mencakup navigasi keyboard, fokus kembali ke input sesudah scan, status yang terbaca lewat teks dan warna, serta pengujian pada HP dan laptop. Terapkan Anti Slop ketika mendesain dan memeriksa layar kiosk serta panel TU.

## 2. Keputusan yang melengkapi spesifikasi

### Absensi dan rekap

- **Satu catatan per anggota per tanggal WIB.** Catat waktu perangkat dan waktu penerimaan server. Server menentukan tanggal WIB dan menghitung ulang status memakai aturan efektif pada tanggal scan. Pindai tepat di batas masuk dihitung hadir. Setelah batas, status terlambat dan menit dibulatkan ke atas. Jam perangkat yang menyimpang saat dibandingkan dengan server diberi tanda untuk diperiksa ketika koneksi tersedia.
- **Konflik antar-kiosk.** Simpan waktu masuk paling awal dan waktu pulang valid terakhir. Pulang sebelum batas jadwal diberi tanda “Pulang awal”. Pulang tanpa catatan masuk ditandai “Perlu diperiksa” sampai scan masuk tersinkron atau TU mengoreksi. Urutan pengiriman tidak menentukan hasil akhir.
- **Koreksi dan alpa.** Urutan prioritas status adalah koreksi manual TU, scan masuk yang valid, lalu alpa otomatis. Scan offline yang diterima belakangan dapat mengganti alpa otomatis. Koreksi TU tetap berlaku sampai dicabut lewat tindakan yang tercatat. Tombol “Tandai alpa” menampilkan tanggal WIB dan jumlah calon, hanya mencakup hari efektif serta anggota yang aktif pada tanggal itu, dan aman dijalankan ulang.
- **Hari efektif dan persentase.** Gunakan `(H + T) / hari efektif selama anggota aktif × 100%`. Sakit, Izin, Dispensasi, dan Alpa tampil sebagai status terpisah. Dispensasi tidak menambah pembilang menurut rumus awal. Rekap menampilkan “Belum tercatat” sebelum penandaan alpa dan tanda rekap sementara bila ada hari efektif yang belum diselesaikan. Jika jumlah hari efektif nol, tampilkan `—`.
- **Isi QR.** Usulan perubahan adalah memakai kode kartu pendek dan acak yang unik, agar QR dari sekolah lain tidak cocok dengan NISN/NIP yang kebetulan sama dan kartu hilang bisa dicabut. Input manual dan teks pada kartu tetap memakai NISN/NIP. QR berfungsi sebagai pengenal pada kiosk yang diawasi petugas dan bisa disalin.

### Antrean offline dan akses

- **Antrean per perangkat, akun, dan sekolah.** Setiap scan punya ID tetap. Server memberi hasil per ID setelah penulisan berhasil. Kiosk hanya membuang peristiwa yang dikonfirmasi, termasuk pengiriman ulang yang sudah diproses. Jika sesi habis, petugas masuk ulang untuk sekolah dan akun yang sama. Pergantian sekolah menunggu antrean lama selesai atau diselesaikan operator melalui prosedur pemulihan yang tercatat sebelum data lokal dihapus.
- **Batas mode offline.** Penggunaan offline dimulai setelah login online dan bootstrap sukses. Sesi kiosk offline punya masa berlaku terbatas yang diterbitkan server, dengan usulan awal 72 jam. Server mengecek ulang akun dan perangkat saat sinkronisasi. Data kiosk hanya mencakup kolom yang dibutuhkan untuk scan dan pencarian. Saat logout, roster lokal dibersihkan setelah status antrean terselesaikan. Operator memeriksa kapasitas browser dan diberi pesan jelas jika penyimpanan gagal. Pemulihan catatan saat perangkat hilang atau penyimpanan browser terhapus dilakukan lewat koreksi TU berdasarkan catatan petugas.
- **Autentikasi.** Usulkan passkey untuk admin dan petugas, dengan kode aktivasi sekali pakai serta alur pemulihan oleh admin sekolah atau pengelola deployment. Uji dukungan passkey pada perangkat pilot. Jika formulir password dari `app_flow.md` menjadi syarat, pilih penyimpanan password dengan KDF yang sesuai panduan OWASP dan buktikan login lolos pengujian di Workers Free sebelum menetapkannya. Gunakan sesi online yang dapat dicabut lewat cookie `HttpOnly`, `Secure`, `SameSite` dan pemeriksaan origin untuk operasi tulis. [Panduan penyimpanan password OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) · [Batas CPU Workers](https://developers.cloudflare.com/workers/platform/limits/)
- **Isolasi sekolah.** Ambil `school_id` dan `role` dari sesi terverifikasi. Gunakan SQL berparameter dengan cakupan sekolah dan foreign key komposit untuk relasi milik tenant. Akun petugas hanya mengakses bootstrap dan sinkronisasi di API operasional. Lindungi respons data pribadi dari cache service worker dan hindari menulis identitas siswa, payload scan, atau kredensial ke log.

## 3. Arsitektur dan kuota Free

- **Frontend:** TypeScript, Preact, Vite, Tailwind, Dexie dan service worker Workbox. QR scanner dimuat ketika kamera dibuka. Unduh aset scanner saat persiapan kiosk agar kamera bisa dipakai offline. Pembuatan QR, parsing CSV, serta ekspor berjalan di browser. Target awal dari spesifikasi adalah JS dan CSS di bawah 70 KB gzip dan respons pencatatan lokal di bawah 50 ms, diukur pada perangkat pilot.
- **Backend:** Satu Cloudflare Worker menjalankan Hono untuk `/api/*` dan melayani hasil build melalui Workers Static Assets. Ini menggantikan Pages Functions pada spesifikasi. Aset langsung tidak menambah kuota request Worker. Uji rute frontend, fallback navigasi PWA, dan respons API yang tidak boleh jatuh ke HTML. [Penagihan Static Assets](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)
- **Database:** D1 melalui binding `DB` dan migrasi SQL Wrangler. Skema mencakup sekolah, akun, sesi, perangkat, anggota dan riwayat kelas, aturan efektif, kalender, pemindaian, absensi harian, dan audit koreksi. Pakai `UNIQUE(school_id, member_id, date)`, indeks rekap `(school_id, date, member_id)`, indeks anggota berdasarkan sekolah, tipe, dan kelas, serta batch transaksional untuk sinkronisasi. Penandaan alpa memakai operasi set dalam SQL. [Migrasi D1](https://developers.cloudflare.com/d1/reference/migrations/)

| Komponen | Batas Free yang relevan |
| --- | --- |
| Worker | 100.000 request per hari dan 10 ms CPU per request HTTP. |
| D1 | 5 juta baris dibaca per hari, 100.000 baris ditulis per hari, 500 MB per database dan 5 GB total per akun. |
| Workers Builds | 3.000 menit build per bulan dan 1 build bersamaan. |

[Batas Workers](https://developers.cloudflare.com/workers/platform/limits/) · [Harga D1](https://developers.cloudflare.com/d1/platform/pricing/) · [Batas D1](https://developers.cloudflare.com/d1/platform/limits/) · [Kuota Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/limits-and-pricing/)

Simulasikan satu sekolah dengan 500 anggota sebagai asumsi awal. Dua scan per anggota berarti hingga 1.000 peristiwa per hari efektif sebelum menghitung penulisan absensi harian, indeks, koreksi, dan alpa. Ukur `rows_read`, `rows_written`, ukuran database dan CPU di staging, termasuk saat beberapa kiosk tersambung kembali bersamaan. Batasi rentang rekap, paginasi hasil, dan atur ukuran batch berdasarkan hasil pengukuran. Jika API atau D1 mencapai batas harian, kiosk tetap mencatat lokal selama penyimpanan dan sesi offline tersedia, lalu mencoba sinkron ulang saat layanan kembali. [Perilaku D1 saat kuota habis](https://developers.cloudflare.com/d1/reference/faq/)

## 4. Tahapan implementasi dan deployment

| Tahap | Hasil yang perlu diverifikasi |
| --- | --- |
| 1. Fondasi | Siapkan repo, skrip build dan pemeriksaan, Wrangler, migrasi lokal dan data sintetis untuk dua sekolah. Jalankan uji autentikasi awal di Worker Free dan pada perangkat target. |
| 2. Tenant dan data master | Implementasikan aktivasi, sesi, role guard, bootstrap, aturan, kalender, data anggota, dan impor. Uji admin dan petugas dari dua sekolah dengan NISN/NIP yang sama. |
| 3. Kiosk dan sinkronisasi | Implementasikan PWA, IndexedDB, kamera, input manual, antrean, dan rekonsiliasi. Uji beberapa hari offline dalam masa izin, reload, tab ganda, keterlambatan pengiriman, dan putus jaringan saat server sudah menyimpan batch. |
| 4. Panel TU | Implementasikan kartu QR, rekap, koreksi, penandaan alpa dan CSV. Uji perpindahan kelas, pergantian bulan dan tahun ajaran, kalender libur, serta hasil cetak A4. |
| 5. GitHub dan Cloudflare | Push kode yang sudah diperiksa ke `origin` pada repo `billyagasi/absensi-sekolah`. Buat D1 staging dan produksi terpisah, atur binding `DB` serta secret, lalu hubungkan repo ke Workers Builds dengan `main` sebagai branch produksi. Jalankan typecheck, pengujian, build, migrasi yang kompatibel dengan versi Worker aktif, lalu deploy. Staging dan preview memakai data sintetis. |
| 6. Pilot | Jalankan smoke test lewat HTTPS, uji satu hari absensi dari masuk sampai ekspor, periksa metrik D1 dan CPU, dan latih TU memulihkan antrean serta melakukan koreksi. Gunakan subdomain `workers.dev` gratis untuk pilot. Sekolah yang sudah memiliki domain dapat memakai subdomainnya ketika siap. |

Git sudah menunjuk ke repo GitHub tujuan. Saat pengecekan, repo lokal belum punya commit dan remote belum menampilkan branch. Setup terhubung memerlukan akses push dan otorisasi Cloudflare Workers & Pages GitHub App. Simpan kredensial sebagai secret Cloudflare dan sediakan petunjuk migrasi, pemulihan data, serta rollback Worker di repo saat implementasi. [Integrasi GitHub dengan Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/) · [Subdomain workers.dev](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)

## 5. Syarat siap dipakai sekolah

- Dua sekolah tidak bisa membaca, mengubah, atau menyinkronkan data satu sama lain. Akun petugas ditolak pada endpoint admin.
- Kiosk yang sudah disiapkan dapat dibuka ulang dan menerima scan masuk dan pulang tanpa internet. Simulasi pengiriman berulang dan dua kiosk menghasilkan satu rekap per anggota per tanggal.
- Check-out tanpa check-in, scan offline setelah alpa, koreksi manual, jam perangkat yang meleset, sesi habis, dan pergantian akun dengan antrean menghasilkan status yang dapat ditindaklanjuti.
- Rekap dan CSV cocok dengan hasil perhitungan manual untuk hari efektif, pindah kelas, keterlambatan, dispensasi, sakit, izin, dan alpa. QR A4 bisa dipindai dari hasil cetak pada perangkat pilot.
- Build dari GitHub dapat diterapkan, proses pemulihan dicoba dengan data sintetis, dan metrik pilot berada di bawah kuota Free. Sebelum data asli dipakai, sekolah menetapkan perangkat yang boleh menyimpan roster, masa simpan lokal, akses ekspor, dan penanggung jawab pemulihan.
