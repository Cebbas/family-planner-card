## Ändrat
- **Färgsynk via tjänst:** färgen som väljs i panelen skickas till Family Planner via tjänsten `family_planner.set_calendar_color`, i stället för att skrivas direkt i Family Planners lagring.
  - Tjänsten tar Family Planners eget lås, så en samtidig sparning i dess sidopanel inte kan skriva över färgen.
  - Den uppdaterar också Family Planners påminnelser.
- **Kräver Family Planner 0.5.2 eller senare.** Med en äldre version skickas ingen färg dit.
