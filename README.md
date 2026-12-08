# OnWay

Útminőség-alapú navigáció. Az első változat egy webes app (PWA), ami vezetés közben a telefon rázkódásérzékelőjével automatikusan észleli a kátyúkat, és felrajzolja őket a térképre.

## Mit tud most

- **Kezdőlap:** napszaknak megfelelő köszönés, úti cél keresése, mentett Otthon és Munkahely, legutóbbi helyek
- **Útvonal választása:** több útvonal, mindegyik útminőség-pontszámmal (a térképen rögzített kátyúk alapján), színezve: zöld jó, sárga közepes, piros rossz. Kíméletes, Kiegyensúlyozott, Leggyorsabb.
- **Navigáció:** következő manőver magyarul, távolság, érkezési idő, kátyúriasztás 250 m-ről („Még ott van” / „Már nincs”), letérés esetén új útvonal
- **Automatikus kátyúészlelés** vezetés közben (kb. 15 km/h fölött), és „Kátyút látok” kézi jelzés
- **Csak vezetek** mód: kátyúgyűjtés útvonal nélkül
- **Út összegzés:** megérte-e a kerülő, hány kátyút kerültél el
- **Beállítások:** érzékenység, automatikus észlelés ki/be, adatok törlése

- **Forgalom:** TomTom API-kulccsal (Beállítások) az útvonal a valós forgalomhoz igazodik, a térképen látszanak a dugók, és navigáció közben 2 percenként megnézi, van-e a dugó miatt gyorsabb út.

A kátyúk egyelőre csak a saját telefonodon tárolódnak. Az útvonaltervezés (OSRM) és a keresés (Photon) ingyenes, nyilvános szolgáltatás, tesztelésre való.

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
- Ellenőrzés: `node detect.test.mjs` és `node nav.test.mjs`

## Következő lépések

- Közös kátyútérkép (Supabase), hogy mindenki lássa a többiek jelzéseit
- Hangos navigáció
