# Kierunki rozwoju (na przyszłość)

Ten plik to czwarty plik pamięci projektu: pojedyncze, nazwane kierunki rozwoju „Dokąd dojadę?" na przyszłość.
Każdy kierunek to osobny wpis z własnym numerem, nie worek. Właściciel, 2026-11-28, dosłownie:
„To będzie plik na zadania rozwijające projekt, na przyszłość, niekoniecznie poprawiające jakość produktu teraz lub łatające jakieś luki."

## Czym ten plik NIE jest
- Nie jest kolejką pracy. Zadania poprawiające jakość, luki i błędy idą do `ZADANIA-DO-ZROBIENIA.md`.
- Nie zawiera projektów rozwiązań, statusów, dowodów ani listy plików — bo nic z tego jeszcze nie istnieje.

## Zasada odczytu
**Do tego pliku sięga się TYLKO na wyraźną prośbę właściciela.**
- Nie czyta się go przy planowaniu fali.
- Nie bierze się z niego zadań z własnej inicjatywy.
- Nie czyta się go w całości przy okazji innej pracy.

## Numeracja i przenoszenie
- Identyfikatory `Z-NNN` są z tej samej, wspólnej numeracji co pozostałe pliki pamięci projektu. Numer nigdy nie jest używany ponownie.
- Wpis stąd trafia do `ZADANIA-DO-ZROBIENIA.md` tylko decyzją właściciela. Numer przy przeniesieniu zostaje ten sam.
- Wskaźnik „najwyższy użyty numer" jest jeden dla całego projektu i mieszka w nagłówku `ZADANIA-DO-ZROBIENIA.md`.

## Format wpisu
- `### Z-NNN [Pn] nazwa`
- `Na czym polega` — 2–3 zdania po ludzku: co użytkownik by z tego miał.
- `Skąd się wzięło` — źródło wpisu z datą.
- `Czego nie wiemy` — co trzeba rozstrzygnąć, zanim da się to wycenić.

---

### Z-089 [P3] Osadzanie strony w iframe
- Na czym polega: udostępnienie strony do osadzenia w cudzej witrynie (iframe), żeby lokalny portal, blog o mieście albo strona pośrednika nieruchomości mogły mieć działające „Dokąd dojadę?" u siebie, bez przejścia użytkownika na naszą domenę. Technicznie wykonalne bez backendu, bo strona jest statyczna.
- Skąd się wzięło: ustalenie `liczytokena` przy zamykaniu Z-015 (wykonalne statycznie); wydzielone z Z-015 przez kronikarza 2026-11-28 jako Z-089; przeniesione z kolejki do tego pliku decyzją właściciela 2026-11-29 (kierunek rozwoju produktu, nie poprawka jakości ani łatanie luki; nikt o osadzanie nie prosił; zadanie nie mogło wejść do wdrożenia bez decyzji właściciela).
- Czego nie wiemy: trzy rzeczy do rozstrzygnięcia, zanim powstanie projekt. (1) Wygląd w małej ramce: panel sterowania zajmuje dziś połowę ekranu, więc w ramce 600×400 trzeba albo zwijać go domyślnie, albo zrobić uproszczony tryb (drugi layout do utrzymywania). (2) Czy w ramce widać źródło danych i autora: w ramce nie ma paska adresu, bez podpisu praca wygląda jak element cudzej strony; z podpisem i przyciskiem wsparcia zabiera miejsce w już ciasnej ramce. (3) Licznik wyświetleń: to jedyna sytuacja, w której liczba wyświetleń dałaby argument w rozmowie z przewoźnikiem, ale licznik oznacza usługę zewnętrzną albo serwer, czyli osobną decyzję łamiącą zasadę „zero zależności".

### Z-091 [P3] Wielojęzyczność interfejsu
- Na czym polega: strona działa po polsku. Kierunek to możliwość wyboru języka interfejsu, żeby osoba nieczytająca po polsku mogła z niej korzystać.
- Skąd się wzięło: wydzielone z Z-016 przy jego zawężeniu 2026-11-28; pierwotne zgłoszenie 2026-11-16 (analityk). Stan: `index.html:2` ma `lang="pl"`, nie ma mechanizmu wyboru języka.
- Czego nie wiemy: które języki; czy tłumaczymy też nazwy przystanków i komunikaty o danych miejskich; skąd biorą się tłumaczenia i kto je utrzymuje.

### Z-092 [P3] Wariant wysokiego kontrastu stref
- Na czym polega: wyraźniejsze granice i kolory pasm czasowych dla osób, którym obecne kolory są za słabe. To NIE jest to samo co tryb ciemny, który zrobiono w Z-044: mapa i kolory pasm zostały tam świadomie jasne.
- Skąd się wzięło: wydzielone z Z-016 przy jego zawężeniu 2026-11-28; pierwotne zgłoszenie 2026-11-16 (analityk). Stan: w `css/style.css` nie ma `prefers-contrast`.
- Czego nie wiemy: czy chodzi o systemowe `prefers-contrast`, czy o własny przełącznik; jak pogodzić wyższy kontrast pasm z czytelnością mapy pod nimi.

### Z-093 [P3] Mapa cieplna zasięgu
- Na czym polega: zamiast pasm czasowych — gradient pokazujący czas dojazdu w każdym punkcie mapy, widoczny od razu.
- Skąd się wzięło: wydzielone z Z-014 przy jego zamknięciu 2026-11-28; pierwotne zgłoszenie 2026-11-16 (analityk).
- Czego nie wiemy: czy gradient ma zastąpić pasma, czy być ich alternatywą; jak liczyć go bez obniżenia responsywności (projekt liczy ciężkie obliczenia w Web Workerze).

### Z-094 [P3] Oś czasu z animacją
- Na czym polega: pokazanie, jak zasięg narasta w czasie (kolejne minuty jako ruch), zamiast statycznych pasm. Obejmuje też „płynne przejścia" z dawnego Z-016 — ich zakres był nigdy niezdefiniowany i został tu ujęty.
- Skąd się wzięło: wydzielone z Z-014 przy jego zamknięciu 2026-11-28; pierwotne zgłoszenie 2026-11-16 (analityk). Obsługa `prefers-reduced-motion` już istnieje (`css/style.css:1415`).
- Czego nie wiemy: czy animacja ma być na żądanie, czy automatyczna; jak liczyć klatki bez przeliczania całego zasięgu za każdym razem.

### Z-095 [P3] Porównanie przed i po
- Na czym polega: dwa warianty obok siebie, na przykład dwa rozkłady albo dwa punkty startu, żeby zobaczyć różnicę zasięgu.
- Skąd się wzięło: wydzielone z Z-014 przy jego zamknięciu 2026-11-28; pierwotne zgłoszenie 2026-11-16 (analityk).
- Czego nie wiemy: tryb porównania w projekcie już istnieje, więc trzeba najpierw ustalić, czym ten kierunek się od niego różni. Dziś to niejasne.

### Z-096 [P3] Dostępność celów z danych publicznych
- Na czym polega: pokazanie, co leży w zasięgu — szkoły, przychodnie, urzędy — oraz ile osób mieszka w zasięgu.
- Skąd się wzięło: wydzielone z Z-014 przy jego zamknięciu 2026-11-28; pierwotne zgłoszenie 2026-11-16 (analityk). Wpis Z-014 wymieniał też „brak dostępności adresu z POI/GUS".
- Czego nie wiemy: skąd dane (POI z OpenStreetMap, dane GUS); jaki rozmiar pobierania (projekt pilnuje wagi danych, bo użytkownik wchodzi z telefonu); czy mieści się w zakazie backendu.

### Z-097 [P3] Kolejne miasta
- Na czym polega: rozszerzenie z 18 miast i aglomeracji na następne.
- Skąd się wzięło: wydzielone z Z-014 przy jego zamknięciu 2026-11-28; pierwotne zgłoszenie 2026-11-16 (analityk).
- Czego nie wiemy: wedle zasad projektu nowe miasto to zmiana w `data/cities.json`, a nie w logice, więc koszt leży w danych i prekompilacji, nie w kodzie. Nie wiadomo, które miasta i z jakimi feedami; nie wyceniono prekompilacji.

### Z-098 [P3] Koleje regionalne
- Na czym polega: włączenie połączeń regionalnych ponad komunikację miejską, żeby zasięg obejmował dojazdy koleją.
- Skąd się wzięło: wydzielone z Z-014 przy jego zamknięciu 2026-11-28; pierwotne zgłoszenie 2026-11-16 (analityk).
- Czego nie wiemy: status stacyjny i klasy tras kolejowych są już w kodzie (Z-007), więc to nie jest start od zera. Nie wiadomo, skąd rozkłady kolejowe i czy ich zakres pokrywa się z feedami miejskimi.
