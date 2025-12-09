# Album of the Day

A pure frontend PWA for tracking your daily album listening journey.

## Project Structure

- `index.html` - Main HTML file with modal dialogs and app structure
- `style.css` - All styles including iOS-safe scrolling and responsive design
- `script.js` - Application logic with data layer abstraction
- `manifest.json` - PWA manifest for installability
- `service-worker.js` - Offline-first caching strategy
- `icon-180.png` - App icon for iOS home screen

## Key Features

### Data Layer
- **LocalStorage** for small datasets (< 50 albums)
- **IndexedDB** automatically used for larger datasets
- Identical API regardless of storage backend
- Periodic data integrity checks with auto-repair
- UUID-based album IDs (never relies on array index)

### Spotify Integration
- Paste a Spotify album link to auto-fetch cover art and artist name
- Extracts album ID for future reference

### Offline-First PWA
- Service worker caches all static assets
- Data cached in Cache API for instant loading
- Works completely offline once loaded

### iOS Optimization
- Native scrolling everywhere
- No scroll traps or blocking
- Safe area insets for notched devices
- Proper touch feedback
- Works as installed PWA on iPhone

## Running the App

The app is served on port 5000 using `npx serve -s . -l 5000`.
