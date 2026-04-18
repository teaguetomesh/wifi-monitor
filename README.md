# Airspace Wi-Fi Monitor

Airspace is a lightweight Electron desktop app that watches your current Wi-Fi link, scans nearby access points through `nmcli`, and estimates which bands and channels look least congested.

## What it does

- Shows your active Wi-Fi connection, including SSID, BSSID, band, channel, rate, and signal strength.
- Scans nearby networks and groups them by 2.4 GHz, 5 GHz, and 6 GHz.
- Scores band congestion based on the number of nearby radios and their signal strength.
- Suggests cleaner channels inside each band so you can retune your router toward a quieter lane.
- Refreshes automatically every 15 seconds, with a manual scan button for spot checks.

## Requirements

- Linux
- NetworkManager with `nmcli` available on `PATH`
- Node.js and npm

## Run it

```bash
npm install
npm start
```

## Notes

- The app currently uses `nmcli`, so it is designed for Linux systems running NetworkManager.
- Congestion scoring is heuristic. It is meant to help you compare bands and channels quickly, not replace a dedicated spectrum analyzer.
- 6 GHz recommendations assume your router and client hardware support that band.
