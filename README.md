# Wagaye · ዋጋዬ

Construction material price checker for Ethiopia – Merkato and local shop prices, shared by the community.

- **Live app:** https://josecoolboy92.github.io/Wagaye/
- Built-in catalog: `catalog.json` (photos in `p/`, category pictures in `ph/`)
- Community features (prices people found, votes, gold/platinum stars, comments, daily limits): `community.js` + Supabase
- Database setup: `supabase-setup.sql` · step-by-step: `SETUP-GUIDE.txt`
- Installable PWA (`manifest.json`, `sw.js`) – Android APK via pwabuilder.com

When you change built-in prices, edit `catalog.json` and bump the cache name in `sw.js` (e.g. `wagaye-v4` → `wagaye-v5`).
