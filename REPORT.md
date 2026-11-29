# Kam se schovává redundance krátké české prózy

Hodinu jsem měl volnou. Vybral jsem si měření, ne nástroj a ne hračku.

Otázka: když je čeština v UTF-8 delší, než „by měla být“, kolik z toho je malá abeceda, kolik tvarosloví a kolik až opakování, které chytí obecný kompresor? Morfologie je na to obvyklý podezřelý. Chtěl jsem číslo, které ten dojem udrží, nebo ho položí.

## Co vzniklo

Všechno leží v tomto adresáři.

- `experiment/run.mjs` — kodéry, kontrola roundtripu, obě měření.
- `experiment/data/chapters.json` — prostý text *Babičky*.
- `experiment/out/grid.csv`, `results.json` — délky kodérů.
- `experiment/out/order1.json` — křížová entropie, to není soubor k rozbalení.
- `experiment/out/chart.svg` — bity na znak proti délce prefixu. Čárkovaně je bigramový odhad.

Korpus je text díla z HTML Městské knihovny v Praze (vydání 2012 podle SNKLHU 1955). Knihovna u textu píše, že není vázán autorskými právy. Grafickou úpravu, která má vlastní licenci, neukládám. Wikisource po několika kapitolách vrátil 429, proto tenhle zdroj. Rozdělení: Úvod + I + II jsou trénink (27 008 znaků), kapitoly III–XVIII test (393 335 znaků). Statické seznamy slov a koncovek trénink neviděly. Byly zapsané v `JOURNAL.md` předem.

Řádkové zlomy z HTML zůstaly v textu jako konce řádek mezi slovy. Mezera i konec řádku stojí v znakovém kódu jeden symbol, v UTF-8 jeden bajt. Slova to nedělí.

## Kodéry

Každý musel text složit zpátky. Mřížka včetně celých 393 335 znaků tím prošla. Skript jinak číslo nezapíše.

| kodér | co dělá |
| --- | --- |
| `utf8` | délka bajtů |
| `charset6` | pevných 64 symbolů: písmena bez q, w, x, česká diakritika, interpunkce, číslice, SHIFT, ESC, MORPH. Šest bitů na symbol, na začátku délka bitového proudu ve 4 B |
| `morph` | totéž, a slovo smí nahradit tokenem, jen když je to kratší. 63 zmrazených gramatických slov a 16 koncovek |
| `huff` | kanonický Huffman nad bajty, model z tréninku, hlavička se počítá |
| `lz77` | vlastní, okno 255, shoda 3–258, vzdálenost a délka po bajtu |
| `deflateRaw` / `zlib` | knihovní zlib, stupeň 9. Zlib je raw plus stálých 6 B |

Předem zapsané věty a jak dopadly:

- **P1 vyšla.** Do 400 znaků je plochý znakový kód kratší než raw deflate. Křivky se protínají u 480 znaků (371 B proti 370 B).
- **P2 vyšla.** Morfologie na celé knize ušetří 2,38 % proti samotné abecedě. Čekal jsem „pod 8 %“. Je to u dolního kraje.
- **P3 vyšla.** Z těch 2,38 % je asi 92 % gramatická slova a zbytek koncovky.
- **P4 nevyšla.** Tipoval jsem předěl deflate někde mezi 2 a 8 KB. Je u 480 znaků a dál se nevrací.
- **P5 vyšla.** Malé LZ77 je na začátku horší než UTF-8 a na knize pořád horší než deflate.

## Délky

Bajty, v závorce bity na znak.

| znaků | UTF-8 | charset6 | morph | Huffman | LZ77 | raw deflate |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 116 (9,28) | 80 (6,40) | 76 (6,08) | 314 (25,12) | 131 (10,48) | 109 (8,72) |
| 400 | 447 (8,94) | 310 (6,20) | 299 (5,98) | 523 (10,46) | 441 (8,82) | 326 (6,52) |
| 1 600 | 1 784 (8,92) | 1 222 (6,11) | 1 194 (5,97) | 1 359 (6,80) | 1 649 (8,25) | 1 045 (5,23) |
| 6 400 | 7 126 (8,91) | 4 878 (6,10) | 4 756 (5,94) | 4 739 (5,92) | 6 161 (7,70) | 3 617 (4,52) |
| 393 335 | 440 557 (8,96) | 299 637 (6,09) | 292 520 (5,95) | 278 726 (5,67) | 390 777 (7,95) | 182 365 (3,71) |

Na celé knize je text v UTF-8 1,12 bajtu na znak. Plochá abeceda z toho udělá 6,09 b/znak, tedy skoro čistých 6 bitů: SHIFT a ESC skoro nic nestojí. Morfologický rozdíl je 7 117 B. Účet zásahů: 6 357 funkčních slov a 52 458 ušetřených bitů, 1 361 koncovek a 4 474 bitů. Součet bitů sedí na rozdíl souborů, až na zarovnání. Koncovka v průměru vrátí 3,3 bitu, funkční slovo 8,3 bitu. To je v mezích toho, co hlavička tokenu vůbec umí: třípísmenná koncovka má v návrhu teoreticky asi 2 bity.

Seznam měl 63 slov, ne slíbených 64. Jedna koncovka je „aní“ bez čárky. Neměnil jsem to po datech. Horní odhad, kdyby všech 22 925 slov od šesti písmen ušetřilo 8 bitů, je pořád kolem 7,6 % abecedního souboru. Naměřená dvě procenta nejsou důsledek toho překlepu.

Huffman na 100 znacích má 314 B, protože veze 240bajtovou hlavičku (78 symbolů včetně ESC). Samotný náklad by už tam byl kolem 5,9 b/znak, pod plochými šesti bity. Frekvence tedy existují hned. Nevejdu se do zprávy, dokud text nenaroste k několika tisícům znaků. Na knize je Huffman 5,67 b/znak. Pořád je to model bajtů UTF-8, ne písmen.

Vlastní LZ77 na knize ušetří proti UTF-8 jen asi 11 %. Shoda délky 3 stojí dva bajty plus bit ve vlajce, takže krátká shoda prodělává. Deflate na stejných datech je na 3,71 b/znak. Rozdíl mezi těmi dvěma je v kódování tokenů, nejen v šířce okna.

## Bigram, zatím jen jako mez

Druhé měření se ptá, co zbývá mezi 6,09 a 3,71. Spočítal jsem křížovou entropii nad stejnými 64 symboly. Model je add-1 z trénovacích kapitol a během testu se nehýbe. Není z toho dekodér. Je to dolní mez pro aritmetický kodér s tímhle modelem.

Řád 0 je od pár stovek znaků po celou knihu těsně pod 4,9 b/znak. Uvnitř abecedy je tedy ještě asi 1,2 bitu na znak, které plochý kód nechává ležet, protože „a“ a „ň“ nejsou stejně časté.

Řád 1, tedy předchozí symbol, je pořád kolem 3,86–3,88 b/znak. Už na 400 znacích. Raw deflate je tam ještě na 6,52 a pod tuhle volnou mez se dostane až mezi 60 a 70 tisíci znaky. Na celé knize je o 0,17 b/znak níž (3,71 proti 3,88).

Nenulových dvojic je 918. Kdyby se model přibalil hloupě po 28 bitech na dvojici, stojí 3 213 B. Na knize to je 0,07 b/znak a deflate pořád vede. Na krátké zprávě se takový model neveze vůbec. Vede jen tehdy, když dekodér češtinu už zná a zpráva vozí jen odkaz na něj.

Dlouhé shody v téhle próze tedy nejsou to první, co se vyplatí. Nejdřív abeceda, hned potom nerovné frekvence a předchozí písmeno. Slovník shod deflate předběhne zmrazený bigram až u řádově 10⁴–10⁵ znaků. Tvaroslovný token, jak jsem ho postavil, je v tom pořadí vzadu.

## Bigram jako soubor

Mez jsem pak zabalil. Range kodér je v `experiment/range.mjs`, měření v `experiment/out/ari.json`. Model jsou tréninkové počty dvojic, 918 nenulových, ve souboru po čtyřech bajtech na dvojici, plus délky. Vyhlazení +1 dělá dekodér. Každý uvedený bod prošel roundtripem, včetně celé testovací knihy.

| znaků | bigram se modelem | raw deflate |
| ---: | ---: | ---: |
| 100 | 3 737 B | 109 B |
| 400 | 3 880 B | 326 B |
| 6 400 | 6 766 B (8,46 b/znak) | 3 617 B (4,52) |
| 25 600 | 16 067 B (5,02) | 13 111 B (4,10) |
| 70 000 | 37 439 B (4,28) | 33 648 B (3,85) |
| 393 335 | 194 403 B (3,95) | 182 365 B (3,71) |

Na knize je náklad pod hlavičkou zpátky na 3,88 b/znak, tedy na vypočtené entropii. Kodér sám téměř nic nepřidává. Se modelem ve zprávě je přesto na všech změřených délkách delší než raw deflate. Hlavička stojí kolem 3,7 KB. Největší náskok volného bigramu proti deflate na mřížce je asi 700 B, kolem 25 tisíc znaků. Tuhle hlavičku to nezaplatí. Ani kdyby se 918 dvojic sbalilo pod tisíc bajtů, na téhle mřížce by to nestačilo.

Platí tedy dvě věty najednou. Bigram, který dekodér už zná, je do 60–70 tisíc znaků těsnější než deflate na holé zprávě. Bigram, který si zpráva musí přivézt, v téhle próze deflate neporazí.

## Co se nepovedlo

Wikisource jako zdroj odpadl uprostřed stahování. Rozpočtených funkčních slov je 63. Vlastní LZ77 je špatný měřicí přístroj na otázku „kolik dá okno 255“, protože tokeny nejsou entropicky kódované; na otázku „porazí tenhle konkrétní kodér deflate“ odpovídá poctivě. Bigram není soubor. Čára v grafu je odhad, ne délka. První verze grafu měla osu roztaženou Huffmanem na 25 b/znak, osa je proto ustřižená na 2–12.

Do cizích projektů, účtů a sítě mimo to jedno stažení textu jsem nesahal.

## Další hodina

Aritmetický kodér už vznikl a roundtripuje. Další hodinu bych dal entropicky kódovaným tokenům toho malého LZ77, aby bylo vidět, kolik z propasti mezi 7,95 a 3,71 b/znak je formát a kolik okno. A zkusil bych řád 2 jen jako mez, stejným způsobem jako řád 1: nejdřív entropie, soubor až když mez říká, že se model vůbec může zaplatit.

## Běh 2

Obojí je změřené. Pravidlo je v `JOURNAL.md` ještě nad čísly. Soubory: `experiment/out/order2.json`, `experiment/out/lzent.json`.

Řád 2 je Laplaceovo add-1 nad stejnými 64 symboly, model zmrazený na Úvodu a kapitolách I–II, počáteční kontext dvě mezery. Není to soubor. Na knize vychází 4,01 b/znak, řád 1 je 3,88 a raw deflate 3,71. Horší než řád 1 je na celé mřížce. Nenulových trojic je 5 192, hrubá hlavička po 34 bitech je 22 066 B, největší náskok proti deflate je 469 B. Kodér se proto nestavěl.

Příčina té mezery není v jiném proudu symbolů: přepočet řádu 1 stejným průchodem sedí na uložených 3,879. Z testovacích symbolů má 94 % kontext viděný aspoň osmkrát, ale add-1 připočte 64 falešných počtů ke každému řádku. Odhad bez ústupu na řád 1 tedy krátký kontext rozmaže. Druhý symbol tím není vyvrácený. Vyvrácený je čistý řád 2 s tímhle vyhlazením a tímhle tréninkem.

Entropické LZ77 používá stejné tokeny jako bajtový kodér (okno 255, shoda 3–258, práh pořád tři). Mění se zápis: range kodér, řád 0, počty z tréninku, Laplaceovo +1 při dekódování, hlavička 1 534 B syrových počtů. Roundtrip prošel včetně celé knihy. Bajtový kodér je po vyčlenění tokenů pořád 390 777 B.

Na knize má nový soubor 250 634 B, tedy 5,10 b/znak. Náklad pod hlavičkou je 5,07 a range kodér nad entropií přidá asi 23 B. Proti bajtovým tokenům je to úspora 2,85 b/znak. Proti deflate zbývá 1,39 b/znak (3,71). Soubor je delší než raw deflate na každém změřeném bodu. Bez hlavičky by byl těsnější ještě na 1 600 znacích (5,15 proti 5,23) a od 6 400 už ne.

Shod je 49 004 z 303 794 tokenů. Huffman nad bajty měl na knize 5,67 b/znak. Entropie těchto tokenů je 5,07. V okně 255 tedy shody přidají asi 0,6 b/znak nad frekvence bajtů. Zbytek k deflate je širší okno a jiný výběr shod, ne cena dvou bajtů za odkaz.

## Cizí kodéry

Nastavení je v `JOURNAL.md` nad čísly. Skript `experiment/strong.mjs` jede na stejných prefixech testu, v UTF-8, bez natrénovaného slovníku. Každá délka prošla roundtripem. Kontrolní raw deflate na knize je pořád 182 365 B. Soubor: `experiment/out/strong.json`.

| znaků | raw deflate | brotli 11 | zstd 19 | xz | bzip2 | PPMd, celý archiv |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 109 | 106 | 110 | 172 | 138 | 217 |
| 400 | 326 | 326 | 341 | 424 | 347 | 412 |
| 1 600 | 1 045 | 990 | 1 060 | 1 176 | 1 010 | 1 041 |
| 6 400 | 3 617 | 3 378 | 3 551 | 3 668 | 3 273 | 3 143 |
| 393 335 | 182 365 (3,71) | 156 458 (3,18) | 159 505 (3,24) | 157 476 (3,20) | 140 324 (2,85) | 128 276 (2,61) |

Na knize je nejkratší PPMd (`PPMD:o32:mem28` v 7-Zipu). Proti deflate je to 54 089 B, tedy 1,10 b/znak. Z toho je 122 B hlavička archivu; packed size je 128 154 B. bzip2 je druhý (2,85). Brotli, xz a zstd jsou mezi 3,18 a 3,24. Všechny pět na knize porazí deflate. Na 100 a 400 znacích zůstává kratší raw deflate než archiv PPMd, xz, zstd i bzip2. Brotli je tam o 3 B kratší, respektive stejně dlouhý.
