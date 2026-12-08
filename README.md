# OnWay

Útminőség-alapú navigáció. Az első változat egy webes app (PWA), ami vezetés közben a telefon rázkódásérzékelőjével automatikusan észleli a kátyúkat, és felrajzolja őket a térképre.

## Mit tud most

- Valódi térkép (OpenFreeMap, MapLibre)
- GPS: a saját helyed a térképen, megtett távolság
- Automatikus kátyúészlelés (csak mozgás közben, kb. 15 km/h fölött)
- „Kátyút látok” gomb kézi jelzéshez
- Kátyúk törlése egyenként (koppints rá) vagy mind egyszerre (Beállítások)
- Állítható érzékenység
- Telepíthető a kezdőképernyőre, a képernyő ébren marad figyelés közben

A kátyúk egyelőre csak a saját telefonodon tárolódnak.

## Közzététel GitHub Pages-en

1. A repó oldalán: **Settings → Pages**
2. **Source:** Deploy from a branch
3. **Branch:** `main`, mappa: `/ (root)` → **Save**
4. Pár perc múlva a címe: `https://<felhasználónév>.github.io/OnWay/`

## Telefonon

1. Nyisd meg a fenti címet (iPhone-on Safariban, Androidon Chrome-ban).
2. **Megosztás → Hozzáadás a kezdőképernyőhöz** (Androidon: menü → Alkalmazás telepítése).
3. Tedd a telefont tartóba, nyomd meg az **Indulás** gombot, és engedélyezd a helyadatot meg (iPhone-on) a mozgásérzékelőt.

## Fejlesztés

- Nincs build lépés: sima HTML + JavaScript modulok.
- Helyi kipróbálás: `python3 -m http.server` a mappában, majd `http://localhost:8000`.
- Az észlelés ellenőrzése: `node detect.test.mjs`

## Következő lépések

- Közös kátyútérkép (Supabase), hogy mindenki lássa a többiek jelzéseit
- Útvonaltervezés útminőség alapján
