# Modern Rollo-Schalter

Eine moderne Home-Assistant-Custom-Card zum Steuern eines einzelnen Rollos (`cover.*`) – im selben Design wie die Modern Temperature Chart Card, der Modern Mehrfach-Dimm-Schalter und der Modern Mehrfach-Schalter. Mit animiertem SVG-Fenster, frei einstellbaren Fahrzeiten, animierter Wetter-Aussicht und Dark-/Light-Mode.

![Modern Rollo-Schalter hell](https://raw.githubusercontent.com/timo-reuter/modern-rollo-schalter/main/modern-rollo-schalter-hell.png)

## Highlights

- **Animierte Fensterbühne:** Zeigt den Behang beim Rauf- und Runterfahren entsprechend den konfigurierten Fahrzeiten (`travel_time_up` / `travel_time_down`).
- **Animiertes Wetter im Fenster:** Regen, Schnee, Wolken, Sonne, Gewitter, Nebel und Wind – gesteuert über eine `weather.*`-Entität, nachts über `sun.sun` abgedunkelt (`use_sun`).
- **Reload-sichere Animation:** Merkt sich den Startzeitpunkt, sodass die Restzeit auch nach einem Neuladen der Seite (F5) stimmt. Bei Stopp hält der Behang ohne Springen an der aktuellen Stelle.
- **Saubere Home-Assistant-Steuerung:** Sendet ausschließlich `cover.open_cover`, `cover.close_cover` und `cover.stop_cover` – keine versteckten Timer und keine automatische Abschaltung durch die Karte.
- **Dark und Light Mode:** Nutzt die Theme-Variablen von Home Assistant mit Ambient-Glow und feinen Rahmen.
- **Visueller UI-Editor und Zahnrad-Menü:** Fahrzeiten (auch Dezimalwerte wie `30.5`), Akzentfarbe, Titel, Wetter-Entität und Stopp-Taste lassen sich direkt in der Oberfläche anpassen und als YAML exportieren.

## Beispiel-Konfiguration

```yaml
type: custom:modern-rollo-schalter
entity: cover.rollo_kuche
title: "Küche"
subtitle: "Rollo Ostseite"
accent_color: "#f97316"
travel_time_down: 30
travel_time_up: 30.5
show_stop: true
weather_entity: weather.forecast_home
use_sun: true
```

## Screenshots

![Modern Rollo-Schalter hell](modern-rollo-schalter-hell.png)

![Modern Rollo-Schalter dunkel](modern-rollo-schalter-dunkel.png)
