# DRB Finance v3
Buka `index.html` (Mode Lokal, data hanya di perangkat ini).

## Mode tim (Supabase)
1. Jalankan `supabase_schema.sql` di SQL Editor.
2. Matikan pendaftaran publik (Authentication > Sign Up), karena semua akun login bisa membaca data.
3. Buat user, lalu ubah `role` di tabel `profiles` (admin/editor/viewer).
4. Isi `config.js`. Gunakan anon key, jangan service_role.

Riwayat perubahan ada di tabel `audit_log`. Cetak/PDF menghasilkan format LPJ.
Jika mengubah class Tailwind, build ulang: `npx tailwindcss@3.4.17 --content ./index.html,./app.js -o tailwind.css --minify`
