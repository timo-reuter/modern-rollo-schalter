# Modern Rollo-Schalter

Eine moderne Home-Assistant-Karte zum Steuern eines einzelnen Rollos (`cover.*`) mit animiertem SVG-Fenster, realistischen Fahrzeiten und animierter Wetter-Aussicht. Im einheitlichen Design der Modern Temperature Chart Card, des Modern Mehrfach-Dimm-Schalters und des Modern Mehrfach-Schalters.

Hell:

![Modern Rollo-Schalter hell](modern-rollo-schalter-hell.png)

Dunkel:

![Modern Rollo-Schalter dunkel](modern-rollo-schalter-dunkel.png)

## Funktionen

- **Klare Bedienung:** Große Rauf- und Runter-Tasten mit SVG-Icons sowie eine optionale Stopp-Taste.
- **Reine Cover-Befehle:** Die Karte ruft ausschließlich `cover.open_cover`, `cover.close_cover` und `cover.stop_cover` auf. Es werden keine Abschalt-Timer an den Motor gesendet – die Endabschaltung übernimmt weiterhin Home Assistant bzw. der Aktor.
- **Zeitgenaue Rollo-Animation:** Der Behang fährt im animierten Fenster mit der eingestellten Dauer (`travel_time_down` / `travel_time_up`, auch Dezimalwerte wie `30.5`).
- **Positionstreu nach F5 und Stopp:** Der Startzeitpunkt wird gemerkt, sodass die Animation nach einem Neuladen mit der richtigen Restzeit weiterläuft. Bei Stopp bleibt der Behang an der aktuellen Stelle stehen.
- **Animiertes Wetter im Fenster:** Die Aussicht hinter dem Behang zeigt Regen, Schnee, Wolken, Sonne, Gewitter, Nebel und Wind – gesteuert über eine `weather.*`-Entität. Mit `use_sun` wird nachts (über `sun.sun`) auf Dunkelheit umgeschaltet.
- **Dark und Light Mode:** Nutzt die Theme-Variablen von Home Assistant, mit Ambient-Glow und feinen Rahmen.
- **Visueller Editor und Zahnrad-Menü:** Entität, Fahrzeiten, Wetter-Entität, Akzentfarbe und Stopp-Taste direkt in der Oberfläche einstellen, mit 1-Klick-YAML-Export.

## Installation

### Über HACS (empfohlen)

1. HACS öffnen, oben rechts Drei-Punkte-Menü → Benutzerdefinierte Repositories
2. Repository-URL eintragen: `https://github.com/timo-reuter/modern-rollo-schalter`
3. Kategorie Dashboard wählen und hinzufügen
4. Nach Modern Rollo-Schalter suchen, installieren und Browser neu laden

### Manuelle Installation

1. `modern-rollo-schalter.js` aus dem neuesten Release herunterladen
2. Datei unter `/config/www/modern-rollo-schalter.js` ablegen
3. Einstellungen → Dashboards → Ressourcen: URL `/local/modern-rollo-schalter.js?v=1.1`, Typ JavaScript-Modul
4. Seite mit Strg + F5 neu laden

## Konfiguration

```yaml
type: custom:modern-rollo-schalter
entity: cover.rollo_kuche
title: Küche
subtitle: Rollo Ostseite
accent_color: "#f97316"
travel_time_down: 30
travel_time_up: 30.5
show_stop: true
weather_entity: weather.forecast_home
use_sun: true
```

| Option | Standard | Beschreibung |
|---|---|---|
| `entity` | – | Rollo-Entität (`cover.*`), Pflicht |
| `title` | leer | Kartentitel |
| `subtitle` | leer | Untertitel |
| `icon` | leer | optionales MDI-Icon |
| `accent_color` | `#f97316` | Akzentfarbe der Karte |
| `travel_time_down` | `30` | Fahrzeit Runter in Sekunden (auch Dezimal, z. B. 30.5) |
| `travel_time_up` | `30` | Fahrzeit Rauf in Sekunden |
| `show_stop` | `true` | Stopp-Taste anzeigen |
| `weather_entity` | leer | `weather.*`-Entität für die Wetter-Animation im Fenster |
| `use_sun` | `true` | nachts über `sun.sun` auf Dunkelheit umschalten |

## Lizenz

MIT
