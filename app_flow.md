# APP_FLOW.md — Alur Detail Aplikasi Absensi Multi-Sekolah (Offline-First Kiosk)

## 1. Aktor & Hak Akses (Role-Based Access Control)
Aplikasi mendukung banyak sekolah (**Multi-Tenant**) dalam satu deployment. Setiap sekolah memiliki kode unik (`school_code`) dan dua peran pengguna:

1. **Admin Sekolah (`role: 'admin'`)** — Kepala Sekolah / Staf Tata Usaha (TU)
   - Mengelola data master siswa & guru (input satuan maupun *bulk paste* dari Excel/CSV).
   - Mengatur jam batas masuk (*check-in deadline*) dan jam pulang (*check-out time*) per tipe anggota (Siswa vs Guru).
   - Mencetak lembar Kartu QR Code ukuran A4 per kelas.
   - Melihat dashboard rekapitulasi harian & bulanan, mengoreksi status kehadiran manual (Sakit/Izin/Dispen), menjalankan penandaan Alpha massal, dan mengunduh laporan CSV.
2. **Petugas Piket / Perangkat Kiosk (`role: 'scanner'`)** — Guru Piket / Laptop Gerbang
   - Hanya memiliki akses ke antarmuka **Kiosk Scanner** (Mode Check-In & Mode Check-Out).
   - Melakukan pemindaian QR Code kartu siswa/guru menggunakan kamera HP atau input cepat NISN/NIP via keyboard/USB barcode scanner.

---

## 2. Alur Autentikasi & Inisialisasi Offline (`Bootstrap`)

### A. Alur Login Multi-Sekolah
1. Pengguna membuka aplikasi (PWA) dan memasukkan **Kode Sekolah** (misal: `SMPN1`), **Username**, dan **Password**.
2. Backend memvalidasi kredensial dan mengembalikan **JWT Token** (masa berlaku 30 hari) yang memuat klaim:
   `{ school_id, school_name, academic_year, username, role }`.
3. Frontend menyimpan token dan profil sekolah ke `localStorage` agar perangkat tetap bisa membuka aplikasi meskipun keesokan harinya tidak ada sinyal internet.
4. **Proteksi Isolasi Tenant:** Jika perangkat berganti akun ke sekolah lain saat logout/login ulang, aplikasi otomatis menghapus database **IndexedDB** lokal sebelumnya agar data antar sekolah tidak pernah tercampur.

### B. Alur Sinkronisasi Master Data (`Bootstrap`)
1. Sesaat setelah login berhasil (atau saat tombol *Refresh Data Master* ditekan ketika online), frontend memanggil `GET /api/protected/bootstrap`.
2. Backend mengirimkan daftar `members` aktif (NISN/NIP, Nama, Gender, Tipe, Kelas) dan `attendance_rules` khusus milik `school_id` tersebut.
3. Frontend menyimpan seluruh data master ke **IndexedDB (Dexie.js)** di perangkat.

---

## 3. Alur Operasional Harian (Kiosk Check-In & Check-Out)

Seluruh transaksi di bawah ini dieksekusi **100% secara lokal di perangkat (0 KB kuota internet, `< 50ms`)** sebelum dikirim ke cloud:

### A. Proses Check-In (Masuk)
1. Petugas memilih mode **CHECK-IN** di layar Kiosk.
2. Siswa/Guru mendekatkan Kartu QR ke kamera HP **ATAU** petugas mengetik/memindai NISN/NIP pada kolom input auto-focus (tersedia *autocomplete* nama dari IndexedDB jika lupa membawa kartu).
3. Sistem melakukan pencarian `identifier` di IndexedDB lokal:
   - **Jika tidak ditemukan:** Bunyikan nada error rendah, tampilkan pesan *"ID Tidak Terdaftar di Sekolah Ini"*.
   - **Jika ditemukan:**
     1. Ambil waktu lokal saat ini dalam zona waktu **WIB (`UTC+7`)**.
     2. Ambil `check_in_deadline` sesuai `member_type` (`student` atau `teacher`) dari IndexedDB.
     3. **Kalkulasi Keterlambatan:**
        - Jika `waktu_scan <= check_in_deadline`: set `status = 'hadir'`, `late_minutes = 0`. Bunyikan 1x *beep* nada tinggi.
        - Jika `waktu_scan > check_in_deadline`: set `status = 'terlambat'`, hitung selisih menit ke `late_minutes`. Bunyikan 2x *beep* peringatan.
     4. Simpan/perbarui record di tabel lokal `local_attendances` dengan flag `is_synced = 0`.
     5. Terapkan jeda *anti-double scan* selama **2,5 detik** untuk ID yang sama.

### B. Proses Check-Out (Pulang)
1. Petugas mengubah mode layar Kiosk menjadi **CHECK-OUT**.
2. Siswa/Guru melakukan scan Kartu QR atau input NISN/NIP.
3. Sistem mencatat `check_out_at` dengan jam lokal saat ini (WIB) pada record tanggal hari ini di `local_attendances` dan mengatur `is_synced = 0` (tanpa mengubah status `hadir`/`terlambat` pagi hari).

### C. Alur Background Sync Engine (`Offline -> Online`)
1. Aplikasi memantau status koneksi via `navigator.onLine`, event `window.online`, dan interval pengecekan setiap **30 detik**.
2. Header aplikasi selalu menampilkan indikator status:
   - **Hijau (`Online - Tersinkron`)**: Semua data lokal sudah masuk ke Cloudflare D1.
   - **Kuning/Merah (`Offline - X Antrean`)**: Ada `X` data absensi tersimpan aman di memori HP/komputer menunggu sinyal.
3. Begitu sinyal internet terdeteksi, `syncEngine` mengambil maksimal **100 record** dengan `is_synced = 0` dan mengirimkannya dalam 1 kali request ke `POST /api/protected/sync`.
4. Setelah server mengembalikan `200 OK`, record lokal ditandai `is_synced = 1`.

---

## 4. Alur Pengelolaan Data Master & Kartu QR (Admin)

### A. Input Data Siswa & Guru ("From Scratch")
1. **Input Satuan:** Admin mengisi form (`NISN/NIP`, `Nama Lengkap`, `Gender L/P`, `Tipe Siswa/Guru`, `Kelas`) -> tersimpan ke D1 & langsung muncul di daftar.
2. **Input Massal (Bulk Paste Excel/CSV):** Admin menyalin data dari Excel (`NISN, Nama, L/P, Kelas`) lalu menempelkannya ke kolom import. Aplikasi mem-parsing baris, menampilkan pratinjau validasi, lalu menyimpannya sekaligus via `POST /api/protected/members` (`db.batch()`).

### B. Cetak Lembar Kartu QR (A4 Print-Ready)
1. Admin memilih filter kelas (misal: `VII-A` atau `Semua Guru`).
2. Aplikasi men-generate **QR Code payload pendek** (hanya berisi teks `identifier`, misal `1001`) secara *client-side* agar pola QR besar dan mudah terbaca kamera HP standar.
3. Admin menekan tombol **Cetak Kartu QR**, membuka tampilan bersih `@media print` berformat grid A4 yang memuat: **Nama Sekolah, Gambar QR, Nama Lengkap, NISN/NIP, Gender, dan Kelas**.

---

## 5. Alur Pengelolaan Rekapitulasi & Laporan (Admin)

1. **Filter Rekap:** Admin memilih rentang tanggal (harian atau 1 bulan penuh), tipe anggota (`Siswa` / `Guru`), dan `Kelas`.
2. **Koreksi Status Manual:** Jika ada siswa/guru yang tidak masuk karena sakit atau izin resmi, Admin mengklik tombol edit pada baris nama tersebut untuk mengubah status menjadi **Sakit (`S`)**, **Izin (`I`)**, atau **Hadir (`H`)** beserta catatan (`notes`).
3. **Penandaan Alpha Otomatis (End-of-Day):** Di sore hari, Admin menekan tombol **Tandai Alpha Hari Ini** (`POST /api/protected/admin/generate-alpha`). Sistem otomatis mengisi status **Alpha (`A`)** bagi seluruh anggota aktif yang belum memiliki catatan absensi pada tanggal tersebut.
4. **Kalkulasi Statistik & Export CSV:**
   - Tabel rekap menampilkan rincian jumlah `H`, `T`, `S`, `I`, `A`, **Total Menit Terlambat**, dan **Persentase Kehadiran** (`(H + T) / Total Hari Efektif × 100%`), serta ringkasan jumlah siswa Laki-laki (`L`) dan Perempuan (`P`).
   - Klik **Download CSV** untuk mengunduh file laporan langsung dari browser tanpa membebani server.