# Sabilil Huda Science Academy — School Portal

Ready-made school pages: Score Entry, Class Master, Parent Portal and the offline Management App.
Until the school's server address is set in `assets/api.js`, every page runs in **demo mode** on made-up students.

## New school: change these 3 things
1. `assets/api.js` → `API_URL`: the school's server address.
2. `manifest.json` → `name` and `short_name`, e.g. "Arfat Management" / "Arfat".
3. `assets/icon-192.png` and `assets/icon-512.png` → the school's logo (square PNG, same sizes).

Then: Settings → Pages → Branch `main` → Save. After every later change to the pages, raise `VERSION` in `sw.js`.

Never put PINs, passwords, emails or file IDs in this repository: it is public.

© AHLIY IMAM SOFTWARE SOLUTIONS (A.I. Software Solutions) · Trade Fair Complex, Zoo Road, Kano · 08065725007
