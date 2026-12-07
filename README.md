# Absensi Sekolah

Aplikasi absensi siswa dan guru untuk beberapa sekolah. Panel TU mengelola data anggota, jadwal, kartu QR dan rekap. Kiosk mencatat ke IndexedDB dan menyinkronkan antrean saat koneksi kembali.

## Menjalankan secara lokal

Gunakan Node.js 22 dan npm.

```sh
npm ci
npm run check
npm test
npx wrangler d1 migrations apply absensi-sekolah --local
node scripts/provision.mjs local DEMO "Sekolah Demo" admin
npm run dev
```

Buka alamat localhost yang ditampilkan Wrangler. Klik **Punya kode aktivasi?** dan masukkan kode sekolah, username, serta kode dari file aktivasi yang dicetak lokasinya oleh skrip. Buat password minimal 15 karakter. Kode aktivasi dapat dipakai sekali. Password berlaku selama akun aktif. Simpan file aktivasi di luar repositori.

## Memulai absensi

1. Di **Pengaturan**, admin dapat membuat, menonaktifkan, mengaktifkan, dan menghapus akun dan tetapkan batas masuk, jam pulang, serta pengecualian kalender. Jadwal awal siswa adalah 07.00–14.00 dan guru 07.00–15.00 WIB. Senin–Jumat dihitung efektif secara default.
2. Di **Data anggota**, isi anggota satu per satu atau impor CSV maupun data yang ditempel dari Excel. Urutan kolom adalah NISN/NIP, nama, gender (L/P), dan kelas. Gunakan **Cetak kartu QR** untuk menghasilkan lembar A4.
3. Pada perangkat piket, aktifkan akun saat online. Tunggu data anggota diunduh. Kiosk mendukung kamera, scanner USB yang mengirim Enter, dan pencarian nomor atau nama. Perbarui roster setelah data sekolah atau kode kartu berubah.
4. Periksa antrean di kiosk. Bila ada entri ditolak atau jam yang perlu ditinjau, koordinasikan dengan TU sebelum menutup entri tersebut dari perangkat. Izin pencatatan offline berlaku 72 jam sejak pembaruan data. Sinkronisasi memerlukan sesi online yang aktif.
5. Di **Rekap absensi**, pilih tanggal, tipe, dan kelas. TU bisa meninjau jam scan, mengoreksi status, menandai alpa, dan mengunduh laporan CSV untuk rentang sampai 31 hari.

Pakai akun petugas terpisah per petugas atau perangkat. Simpan kiosk di perangkat sekolah yang terkunci dan hindari mode privat karena data offline bergantung pada penyimpanan browser. Untuk menguji kamera, cetak QR lalu coba pemindaian di perangkat sekolah sebelum hari pertama.

## Deploy dengan Cloudflare

Konfigurasi Wrangler menargetkan akun Cloudflare proyek, dengan database dan binding terpisah untuk staging dan produksi. Panel aplikasi tidak menyediakan pendaftaran sekolah publik.

- [Produksi](https://demo.absensi-sekolah.workers.dev) memakai Worker `demo` dan D1 `absensi-sekolah`.
- [Staging](https://absensi-sekolah-staging.absensi-sekolah.workers.dev) memakai Worker dan D1 `absensi-sekolah-staging`.

```sh
npm ci
npm run check
npm test
npm run build
npx wrangler d1 migrations apply absensi-sekolah-staging --env staging --remote
npx wrangler deploy --env staging
npx wrangler d1 migrations apply absensi-sekolah --remote
npx wrangler deploy
```

Gunakan `node scripts/provision.mjs production KODE "Nama Sekolah" admin /lokasi/pribadi/aktivasi.txt` untuk setiap sekolah baru. Untuk staging, gunakan argumen `staging` dan data sintetis. Untuk memulihkan akun admin, jalankan perintah yang sama dengan file aktivasi baru dan argumen `--recover`. Pemulihan mengganti password dan mengakhiri sesi lama. Penghapusan akun di panel mencabut akses dan mempertahankan riwayat absensi. Sesi online berlaku 12 jam.

Untuk Workers Builds, hubungkan repo `billyagasi/absensi-sekolah` ke Worker produksi dan pilih `main`. Gunakan build command `npm run check && npm test && npm run build` dan deploy command `npx wrangler d1 migrations apply absensi-sekolah --remote && npx wrangler deploy`. Build token membutuhkan hak menulis Worker dan D1. Preview otomatis dimatikan karena staging punya database khusus. [GitHub di Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/)

Periksa `/api/health` setelah deploy, lalu uji login dan pengambilan rekap di staging. Untuk rollback kode, gunakan versi Worker sebelumnya yang kompatibel dengan skema D1. Uji pemulihan data di staging sebelum menggunakan pemulihan D1 produksi. [Rollback Worker](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/) · [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)

[Spesifikasi alur](app_flow.md) · [Spesifikasi stack](docs.md) · [Rencana implementasi](PLAN.md)
