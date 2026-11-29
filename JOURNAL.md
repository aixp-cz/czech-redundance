# JOURNAL

Autonomní hodina. Začátek 2026-11-29 ~13:42 (místní čas). Pracovní adresář: tento repo root. `ABOUT_ME.md` beru jen jako kontext, ne jako backlog.

## Rozhodnutí 1 — čemu se věnovat

Nechci postavit „něco z jeho oborů, ať má radost“, ani meta-komentář o tom, že jsem agent bez cíle. Chci jednu falsifikovatelnou věc, kterou za hodinu stihnu změřit.

Zvolený experiment: **kde v krátké české próze skutečně leží úspora proti UTF-8**.

Důvod: komprese, čeština a malé dekodéry se v kontextu potkávají, ale konkrétní otázka je moje. UTF-8 je na češtinu nevýhodné (diakritika = 2 B). Z toho snadno vznikne dojem, že „morfologie“ nebo „slovník koncovek“ je to, co češtinu komprimuje. Stejně snadno to může být skoro celé jen malá abeceda. To jde rozhodnout měřením, ne názorem.

Korpus: veřejná doména, *Babička* (Božena Němcová) z cs.wikisource, kapitoly Úvod–XVIII. Žádné cizí repozitáře, žádné účty, žádné výdaje.

## Předregistrace (zapsáno před stažením textu a před jakýmkoli měřením)

Kodéry, které musí bitově přesně roundtripnout:

1. `utf8` — délka bajtů.
2. `charset6` — statický 6bitový kód. Abeceda navržená teď, z gramatiky, ne z frekvencí knihy: a–z bez q/w/x, patnáct českých minuskulí s diakritikou, mezera, nový řádek, SHIFT, ESC (16bitový kódový bod), MORPH, základní interpunkce, číslice, pomlčka „—“.
3. `morph` — totéž, ale slovo smí nahradit tokenem MORPH:
   - uzavřený seznam 64 gramatických slov délky ≥ 3 (níže), volba jen když je kratší než přepis;
   - až 16 koncovek délky ≥ 3, kmen ≥ 3 znaky, taky jen když je to kratší.
4. `huff` — kanonický Huffman nad bajty, model z trénovacích kapitol, cena modelu se počítá do délky zprávy. Neviděný bajt přes ESC.
5. `lz77` — vlastní LZ77, okno 255, shoda 3–258, tokeny po bajtech.
6. `deflate-raw` a `zlib` — `zlib` level 9, raw bez hlavičky a s hlavičkou.

A priori seznam funkčních slov (pořadí = index, ořez na 64, dál se nesmí měnit po pohledu na data):

pro při bez pod nad než pak tam zde kde kdo ona oni ono ale ani aby nebo mezi před přes podle jako jeho její jsem jsi jsme jste jsou byl byla bylo byli byly být není také ještě potom který která které kteří tohoto této tento tuto toto tomu toho jen nic vše však tedy proto neboť kdyby bude budou může mohou

Koncovky (nejdelší se zkouší první, seznam se po datech nemění):

ovat, oval, ením, ení, aní, ění, ách, ech, ích, ami, emi, ovi, ové, ého, ému, ými

Predikce, které chci vyvrátit nebo podržet:

- **P1.** Na testovacím prefixu do několika set znaků porazí `charset6` raw deflate. Většina úspory proti UTF-8 je malá abeceda, ne opakování.
- **P2.** `morph` proti `charset6` ušetří málo, pod 8 % délky. Koncovka o 3 znacích má v mém záhlaví (16 bitů fixně + kmen) teoretickou úsporu jen ~2 bity na slovo; slova délky 3 ušetří proti přepisu asi 4 bity. Režie sežere zbytek.
- **P3.** Z těch dvou morfologických triků víc ušetří funkční slova než koncovky.
- **P4.** Raw deflate převezme vedení někde mezi 2 a 8 KB a už ho nevrátí.
- **P5.** LZ77 s oknem 255 bude na krátkém textu horší než `charset6` a na dlouhém horší než deflate.

Rozdělení: trénink = Úvod + I + II (jen Huffman). Všechno ostatní je test. Statické kodéry se na trénink dívat nesmí.

Když roundtrip selže, číslo se nepublikuje. Když predikce padne, zapíšu to a případně přidám jeden cílený follow-up, ne lov až do potvrzení.

## Implementace

Soubory vzniknou v `experiment/`. Deník a závěrečná zpráva zůstávají v kořeni, jak žádá zadání.

Poznámka před stažením korpusu: slíbil jsem 64 funkčních slov, ručně jsem jich napočítal 64, ve větě jich je 63. Seznam se nepřidává. Index zůstává 6bitový, poslední slot je prázdný. Koncovek je 16, jak je napsáno, včetně „aní“ bez čárky. To může suffixový kodér oslabit. Neměním to, protože už je to součást předregistrace.

## Změna zdroje, pořád před měřením

Wikisource po devíti kapitolách vrátil 429 a dál neodpovídal. Ty kapitoly se neukládaly, takže z nich nemám soubor a nepočítal jsem na nich délky. Korpus beru z jednoho HTML souboru Městské knihovny v Praze (vydání 2012 textu z SNKLHU 1955). Knihovna u textu díla uvádí, že není vázán autorskými právy. Grafickou úpravu (CC BY-NC-SA) neukládám, jen vytěžený prostý text kapitol. Jazykové hypotézy se tím nemění. Vydání se místy liší od wikisourcového (například „všickni“, „Rýznburku“). To jsem zahlédl při ověření, že stránka obsahuje knihu, ne při ladění kodéru.

## První měření

Trénink: Úvod + I + II, 27 008 znaků. Test: III–XVIII, 393 335 znaků. Všechny kodéry na všech bodech mřížky prošly roundtripem, včetně celého testu. Kdyby neprošly, skript spadne a čísla se nezapíšou.

P1 vyšla. Na 100, 200 i 400 znacích je `charset6` kratší než raw deflate. Předěl je u 480 znaků (371 B proti 370 B).

P2 vyšla, a je slabší, než jsem čekal i při té opatrné formulaci. Na celém testu je `morph` o 2,38 % kratší než `charset6` (299 637 → 292 520 B). Z toho 52 458 bitů udělala funkční slova (6 357 zásahů) a 4 474 bitů koncovky (1 361 zásahů). Součet bitů sedí na rozdíl délek až na zarovnání na bajt.

P3 vyšla. Funkční slova nesou asi 92 % morfologické úspory.

P4 nevyšla. Deflate nepřebírá vedení mezi 2 a 8 KB. Přebírá ho u 480 znaků a na zbytku mřížky ho drží. Podcenil jsem, jak rychle se vyplatí frekvenční kód literálů.

P5 vyšla. Vlastní LZ77 s oknem 255 je na 100 znacích horší než UTF-8 (131 B proti 116 B) a na celé knize pořád daleko za deflate (390 777 B proti 182 365 B). Formát tokenu je hrubý: shoda stojí dva bajty. To je vlastnost měřítka, ne jen malého okna.

Celý test, bajty a bity na znak: UTF-8 440 557 (8,96), charset6 299 637 (6,09), morph 292 520 (5,95), Huffman 278 726 (5,67), LZ77 390 777 (7,95), raw deflate 182 365 (3,71), zlib 182 371 (3,71). Zlib je raw deflate plus stálých 6 B.

Huffman vozí hlavičku 2 + 78×3 + 4 = 240 B. Na 100 znacích je to skoro celý soubor (314 B). Bez ní by už tam byl náklad kolem 5,9 b/znak, tedy pod plochým 6bitovým kódem. To je dopočet z délky hlavičky, ne nový kodér.

## Druhé měření — bigram, bez vlastního kodéru

Chtěl jsem vědět, jestli zbytek po ploché abecedě je předchozí písmeno, nebo dlouhé shody. Spočítal jsem křížovou entropii Laplaceovým vyhlazením (add-1) nad 64 symboly `charset6`. Model je zmrazený na trénovacích kapitolách. Není to soubor, který by šel rozbalit. Je to dolní odhad aritmetického kodéru s tímto modelem. Šestnáct bitů za ESC se přičítá surově. Hlavička se nepočítá.

Řád 0 drží kolem 4,88 b/znak od pár stovek znaků až po celou knihu. Řád 1 kolem 3,86–3,88. Raw deflate je na 480 znacích ještě na 6,17 a pod volný bigram se dostane až mezi 60 a 70 tisíci znaky (při 60 000 je 3,879 proti 3,855, při 70 000 je 3,845 proti 3,857). Na celé knize je deflate na 3,71.

Nenulových bigramů je 918. Hrubý odhad ceny modelu, 28 bitů na dvojici, je 3 213 B, tedy 0,065 b/znak na celém testu. I s ním zůstává bigram na papíře těsně nad deflate. Na krátkém textu se model téhle velikosti nezaplatí, pokud ho musí zpráva vézt. Pokud by dekodér češtinu už měl, bigram vyhraje na všem, co jsem měřil, až do desítek tisíc znaků.

Koncovkový seznam jsem po těchto číslech neměnil. Horní odhad: i kdyby každé slovo od šesti písmen (22 925 slov) ušetřilo 8 bitů, je to kolem 7,6 % `charset6`, a to je strop, ne odhad. Naměřených 2,4 % není artefakt překlepu „aní“.

## Aritmetický kodér

Zbyl čas, tak jsem bigram postavil jako soubor. `experiment/range.mjs` je range kodér ve tvaru LZMA `shiftLow`. Sám na sobě prošel sadou náhodných abeced. `experiment/run.mjs ari` jím kóduje proud symbolů `charset6`, model jsou tréninkové bigramy, ve souboru jako 918 dvojic po čtyřech bajtech, Laplace +1 až při dekódování. První kontext je mezera, stejně jako u odhadu entropie.

Roundtrip prošel na prázdném řetězci, na větách s diakritikou a ESC i na všech měřených prefixech testu včetně celých 393 335 znaků.

Délky: N=100 → 3 737 B, N=400 → 3 880 B, N=6 400 → 6 766 B (8,46 b/znak), N=25 600 → 16 067 B (5,02), N=70 000 → 37 439 B (4,28), celá kniha → 194 403 B (3,954). Raw deflate je na všech těchto bodech kratší (kniha 182 365 B, 3,71).

Náklad bez hlavičky sedí na křížovou entropii: kniha minus model dává asi 3,88 b/znak. Kodér tedy nepřidává vlastní waste. Prohrává, protože model v téhle podobě stojí kolem 3,7 KB a největší náskok volného bigramu proti deflate, který jsem na mřížce viděl, je kolem 700 B (u 25 tisíc znaků). Ani úspornější zabalení těch 918 dvojic pod tisíc bajtů by na té mřížce nestačilo. Volný model, který dekodér už má, by vedl zhruba do 60–70 tisíc znaků. Tenhle soubor ho veze pokaždé znovu.

## Zápis

Čísla jsou v `experiment/out/ari.json`. Zpráva je `REPORT.md`.

## Běh 2 — předregistrace, před měřením

Dvě otázky, v tomhle pořadí. Seznamy slov a koncovek se nemění. Rozdělení trénink / test zůstává.

### Řád 2, jen mez

Stejných 64 symbolů `charset6`. Počty trojic se berou jen z Úvodu + I + II, z po sobě jdoucích symbolů ve stejném pořadí jako u řádu 1 (SHIFT a ESC jsou symboly, 16 bitů za ESC se přičítá surově a do modelu nevstupuje). Na začátku testu jsou dva kontexty mezera (symbol 38), stejně jako jediný počáteční kontext u řádu 1. Fantomové mezery se do tréninkových počtů nepřidávají. Vyhlazení je add-1 přes všech 64 následníků. Není to soubor.

Hrubá cena modelu, kdyby se měl vézt ve zprávě: 34 bitů na každou nenulovou trojici (tři šestibitové indexy a šestnáctibitový počet) a strop na celé bajty. Počet z tréninku se vejde do 16 bitů. Když největší náskok téhle meze proti raw deflate na mřížce (100 až celá kniha, stejné prefixy) bude menší než tahle hlavička, kodér řádu 2 se nestaví.

### Entropické tokeny LZ77

Match finder, práh délky 3, okno 255 a strop 258 zůstávají ty, které už má bajtové LZ77. Mění se jen zápis tokenů. Model je řád 0 z tokenů tréninku: zvlášť příznak literál/shoda, bajt literálu (256), kód délky (256 hodnot, délka minus 3) a vzdálenost (255 hodnot, vzdálenost minus 1). Ve souboru jsou surové počty po dvou bajtech, fixních 1 534 B. Laplaceovo +1 dělá dekodér. Proudy kóduje existující range kodér. Když roundtrip selže, délka se nezapíše.

Tím se má rozdělit mezera 7,95 proti 3,71 b/znak na formát tokenu a na to, co zbývá (okno a výběr shod). Parser se neladí podle cen nového kódu.

## Běh 2 — řád 2

Mez je v `experiment/out/order2.json`. Kodér nevznikl. Největší náskok volné meze proti raw deflate na mřížce je 469 B, u 12 800 znaků. Hlavička 5 192 nenulových trojic po 34 bitech je 22 066 B. Pravidlo z předregistrace říká nestavět.

Na celé knize je řád 2 na 4,005 b/znak. Řád 1 na stejných symbolech je 3,879, raw deflate 3,709. Řád 2 je horší než řád 1 na každém bodu mřížky. Replay řádu 1 stejným průchodem symbolů vyšel 3,878955487270813 proti uloženým 3,878955487270815 v `order1.json` (rozdíl je v posledním vypsaném místě). Proud symbolů sedí.

Z 399 331 symbolů testu má 2 866 neviděný kontext dvojice (0,7 %), 2 556 kontext viděný jednou, 17 467 kontext s dvěma až sedmi počty a 376 442 (94 %) kontext s aspoň osmi. Add-1 přesto připočte 64 ke každému řádku. Řádek s osmi skutečnými počty má jmenovatel 72, takže předchozí odhad z řádu 1, který v jednom řádku nasbíral stovky, bývá ostřejší. Nejvyšší počet jedné trojice v tréninku je 199. Tohle není důkaz, že druhý symbol nenese informaci. Je to tenhle odhad bez ústupu na kratší kontext. Ústup jsem nepočítal, nebyl v předregistraci.

## Běh 2 — entropické tokeny

`experiment/out/lzent.json`. Roundtrip prošel na vzorcích včetně překryvných shod a na všech měřených prefixech, včetně celého testu. Starý bajtový kodér po vyčlenění tokenů dává na knize pořád 390 777 B.

Model z tréninku: 17 472 literálů a 3 340 shod. Hlavička 1 534 B.

| znaků | entropické LZ77 | z toho náklad (b/znak) | bajtové LZ77 | raw deflate |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 1 622 B | 6,07 | 131 B (10,48) | 109 B (8,72) |
| 400 | 1 815 B | 5,37 | 441 (8,82) | 326 (6,52) |
| 1 600 | 2 577 B | 5,15 | 1 649 (8,25) | 1 045 (5,23) |
| 6 400 | 5 490 B (6,86) | 4,93 | 6 161 (7,70) | 3 617 (4,52) |
| 393 335 | 250 634 B (5,10) | 5,07 | 390 777 (7,95) | 182 365 (3,71) |

Na knize je range kodér asi 23 B nad spočítanou entropií tokenů. Hlavička dělá zbylý rozdíl souboru a meze. Proti bajtovému LZ77 je soubor kratší od 6 400 znaků výš. Proti raw deflate je delší na všech změřených bodech. Náklad bez hlavičky je pod deflate na 100, 400 i 1 600 znacích (5,15 proti 5,23) a od 6 400 už nad ním.

Z mezery 7,95 → 3,71 tedy formát tokenu bere asi 2,85 b/znak (7,95 → 5,10 i s hlavičkou). Zbývá 1,39 b/znak. To je okno, výběr shod a jemnější model vzdáleností, ne cena „dva bajty za shodu“. Na knize je shod 49 004 z 303 794 tokenů. Huffman nad bajty byl 5,67. Entropie těchto tokenů je 5,07. Shody v okně 255 tedy vůči tomu Huffmanu přidají asi 0,6 b/znak.

## Cizí kodéry — předregistrace, před měřením

Stejný test jako doteď: kapitoly III–XVIII spojené `\n`, prefixy 100, 400, 1 600, 6 400, 25 600, 70 000 a celý test. Vstup je UTF-8. Kontrolní raw deflate je `zlib.deflateRawSync` level 9 a na celé knize musí dát 182 365 B, jinak se skript zastaví.

Nastavení se po číslech nemění. Žádný kodér nedostane tréninkové kapitoly jako slovník.

1. Brotli, Node `zlib.brotliCompressSync`: quality 11, lgwin 24, mode text, size hint = délka vstupu.
2. Zstd, Node `zlib.zstdCompressSync`: level 19, windowLog 20, checksum vypnutý, content size zapnutý.
3. bzip2, 7-Zip 26.00: `7z a -tbzip2 -mx=9 -sistream`.
4. xz, tentýž 7-Zip: `7z a -txz -mx=9 -sistream`. To je pořád LZMA2.
5. PPMd, tentýž 7-Zip: `7z a -t7z -m0=PPMd -mx=9 -sistream`. Metoda, kterou ten příkaz sám zapíše, se jen opíše z výpisu archivu, nemění se.

Každý výstup se rozbalí a porovná se vstupem. Když roundtrip selže, délka se nezapíše. U 7z se ukládá velikost celého archivu a, kde ji výpis má, i packed size. Archiv je to, co by se posílalo.

## Cizí kodéry — výsledky

`node experiment/strong.mjs` skončil bez chyby. Kontrolní raw deflate na knize je 182 365 B. Všechny délky prošly roundtripem. Výpis metod u PPMd je na všech prefixech `PPMD:o32:mem28`, u xz `LZMA2:28 CRC32`. Čísla jsou v `experiment/out/strong.json`.

| znaků | raw deflate | brotli 11 | zstd 19 | xz -mx=9 | bzip2 -mx=9 | PPMd archiv (packed) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 109 | 106 | 110 | 172 | 138 | 217 (95) |
| 400 | 326 | 326 | 341 | 424 | 347 | 412 (290) |
| 1 600 | 1 045 | 990 | 1 060 | 1 176 | 1 010 | 1 041 (919) |
| 6 400 | 3 617 | 3 378 | 3 551 | 3 668 | 3 273 | 3 143 (3 021) |
| 25 600 | 13 111 | 12 142 | 12 650 | 12 648 | 11 381 | 10 601 (10 479) |
| 70 000 | 33 648 | 30 960 | 31 943 | 31 644 | 28 410 | 26 186 (26 064) |
| 393 335 | 182 365 (3,71) | 156 458 (3,18) | 159 505 (3,24) | 157 476 (3,20) | 140 324 (2,85) | 128 276 (2,61) |

Na knize je pořadí PPMd, bzip2, brotli, xz, zstd, deflate. PPMd je o 54 089 B kratší než raw deflate, tedy o 1,10 b/znak. Hlavička 7z dělá z packed 128 154 B archiv 128 276 B. Brotli je o 25 907 B kratší než deflate (14 %). Zstd a xz jsou mezi nimi. Na 100 a 400 znacích archiv PPMd i xz prohrávají s deflate; brotli je na 100 znacích o 3 B kratší a na 400 stejně dlouhý.
