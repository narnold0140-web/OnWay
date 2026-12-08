# OnWay

Navigáció, ami az útminőséget is figyelembe veszi. Webes app (PWA): vezetés közben a telefon rázkódásérzékelője észleli a kátyúkat, az útvonaltervező pedig a kevésbé kátyús utat ajánlja.

## Mit tud most

- A kezdőlap a napszakhoz igazítva köszön. Innen kereshetsz úti célt, és itt vannak a mentett helyek (Otthon, Munkahely) meg a legutóbbi célok. Gépelés közben javasol.
- Több útvonalat ajánl, mindegyiket útminőség-pontszámmal, amit a rögzített kátyúkból számol. A zöld jó, a sárga közepes, a piros rossz utat jelent. Az útvonalak neve Kíméletes, Kiegyensúlyozott és Leggyorsabb.
- Navigáció közben magyarul mondja a következő manővert, mutatja a távolságot és az érkezési időt. 250 méterrel a kátyú előtt szól, ilyenkor jelezheted, hogy „Még ott van” vagy „Már nincs”. Ha letérsz az útról, újratervez.
- A forgalmat a TomTom adataiból veszi: a térképen látszanak a dugók, és navigáció közben 2 percenként megnézi, van-e gyorsabb út.
- Kb. 15 km/h fölött magától észleli a kátyúkat, a „Kátyút látok” gombbal kézzel is jelezhetsz.
- A „Csak vezetek” mód útvonal nélkül gyűjti a kátyúkat.
- Út végén összegzi, mennyi idő volt a kerülő, és hány kátyút kerültél el.
- A beállításokban állítható az érzékenység, ki- és bekapcsolható az automatikus észlelés, törölhetők az adatok, és a kapcsolatok is ellenőrizhetők.

A kátyúk egyelőre csak a saját telefonodon tárolódnak. Ha a TomTom nem érhető el, az app az ingyenes OSRM útvonaltervezőre és a Photon vagy Nominatim keresőre vált, de ezek tesztelésre valók.

## Közzététel GitHub Pages-en

1. A repó oldalán: **Settings → Pages**
2. Source: **Deploy from a branch**
3. Branch: `main`, mappa: `/ (root)`, majd **Save**
4. Pár perc múlva elérhető: `https://<felhasználónév>.github.io/OnWay/`

## Telefonon

1. Nyisd meg a fenti címet (iPhone-on Safariban, Androidon Chrome-ban).
2. Megosztás → **Hozzáadás a főképernyőhöz** (Androidon: menü → Alkalmazás telepítése).
3. Tedd a telefont tartóba, nyomd meg az **Indulás** gombot, és engedélyezd a helyadatot, iPhone-on a mozgásérzékelőt is.

## Fejlesztés

Nincs build lépés, sima HTML és JavaScript modulok. Helyben így próbálhatod ki: `python3 -m http.server` a mappában, majd `http://localhost:8000`. Az ellenőrzések: `node detect.test.mjs` és `node nav.test.mjs`.

A TomTom-kulcs benne van a kódban, ezért bárki használhatja a napi ingyenes keretét. Nyilvános indulás előtt egy kis szerver mögé kell tenni.

## Következő lépések

- Közös kátyútérkép (Supabase), hogy mindenki lássa a többiek jelzéseit
- Hangos navigáció
