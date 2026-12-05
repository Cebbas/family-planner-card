## Nytt
- **Visa en kalenderhändelse i nedräkningen:** en ny kryssruta "Visa i nedräkningen" finns när man skapar eller redigerar en händelse.
  - Fungerar även för skrivskyddade kalendrar.
  - Följer med om händelsen flyttas i källkalendern.
- **Tjänsten `family_planner.set_calendar_color`:** sätter färg på alla personer och kalendrar som använder en viss kalender. Den används av Cal Combiner 0.0.30 och går också att anropa från automationer.
- **Ikon-nyckelord:** nya val "Bara hela ord" och "Visa bara ikonen".
- **Kalendrar utan eget namn** visar nu kalenderns namn i HA i stället för entitets-id:t.
- **Källhändelser från cal_combiner** visar en förklaring i stället för upprepningsfältet.

## Säkerhet
- Bild-URL:er (från kalenderbeskrivningar och `entity_picture`), ikoner och färger escapas och vitlistas. Tidigare kunde en elak kalenderbeskrivning köra skript i HA:s gränssnitt.
  - Bara `https://` och HA:s egna sökvägar (`/local/`, `/api/`) godtas, så bilder på vanliga `http://`-adresser visas inte längre.

## Fixar
- "Dölj i vecko-/månadskalender" skrev över hela lagringen för dolda händelser.

Innehåller även allt från 0.5.1, som aldrig släpptes separat.
