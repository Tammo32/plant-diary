# 🌿 Plant Diary

A Home Assistant app (add-on) for keeping track of your household plants:
photos, notes, watering history, live soil-moisture readings from your Home
Assistant sensors, and optional AI plant identification using your own
Anthropic API key.

It opens from the Home Assistant sidebar and runs behind your normal Home
Assistant login, so everyone in the house shares the same plant list on any
device without extra passwords or tokens.

## Screenshots

_Shown with demo plants and sample sensor readings._

![Plant list, light theme](docs/screenshots/plant-list-light.png)

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/phone-list.png" alt="Plant list on a phone"/></td>
    <td width="50%"><img src="docs/screenshots/phone-ai-identify.png" alt="AI plant identification in the plant editor"/></td>
  </tr>
  <tr>
    <td align="center">On a phone</td>
    <td align="center">Identify with AI</td>
  </tr>
</table>

![Plant list, dark theme](docs/screenshots/plant-list-dark.png)

## Features

- **Plant cards** with a photo, name, species, notes and a "last watered" date
- **Live soil moisture** from any Home Assistant sensor, refreshed every 30 seconds,
  with Thirsty / Happy / Saturated levels and a **Needs water** badge
- **Manual moisture fallback** for plants without a sensor
- **One-tap "Mark Watered"**
- **AI plant identification** (optional): snap a photo and Claude fills in the
  common and scientific name, a watering tip, light needs, pet safety and
  indoor/outdoor
- **Tags, filters and sorting**: indoor/outdoor, light, pet safety; sort by
  thirstiest, name or longest since watered
- **Photo cropping** with drag, pinch and zoom
- **Light and dark themes** (follows your device by default)
- **Works offline on your network**: React and fonts are bundled when the app is
  built, so the page doesn't load anything from the internet
- **Shared and backed up**: data lives in the app's `/data` folder, so it's in
  your Home Assistant backups

## Installation

Requires Home Assistant OS or a Supervised install (anything with the app store /
add-on store).

1. In Home Assistant, go to **Settings → Apps → App store** (called
   **Add-on store** on older versions).
2. Open the **⋮** menu (top right) → **Repositories**.
3. Add `https://github.com/Tammo32/plant-diary` and close the dialog.
4. Find **Plant Diary** in the store, open it and press **Install**.
   The first install takes a few minutes because it downloads React and the
   fonts while building.
5. (Optional) Add your Anthropic API key on the **Configuration** tab. See below.
6. Press **Start**, and turn on **Show in sidebar**.

[![Add repository to my Home Assistant](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2FTammo32%2Fplant-diary)

## Configuration

| Option | Required | Default | Description |
|---|---|---|---|
| `anthropic_api_key` | No | _(empty)_ | Your own Anthropic API key, used only for AI plant identification. |
| `ai_model` | Yes | `claude-sonnet-5-5` | The Claude model used for identification. |

```yaml
anthropic_api_key: "sk-ant-..."
ai_model: claude-sonnet-5-5
```

### Bring your own Anthropic key

AI identification is optional. Everything else works without it.

1. Create a key at [console.anthropic.com](https://console.anthropic.com/)
   (you'll need an account with API credit).
2. Paste it into **Settings → Apps → Plant Diary → Configuration →
   Anthropic API key**, then **Save** and restart the app.

The key is stored by Home Assistant in the app's options and only used by the
app's server when you press **Identify with AI**. It is never sent to your
browser and is not part of this repository. Each identification sends the
(compressed) plant photo to the Anthropic API and is billed to your account.

### Moisture sensors

In the plant editor, type a sensor's entity ID or press **Browse** to pick from
your sensors. Any numeric sensor that reports moisture as a percentage works.
The app reads sensors through the Supervisor, so there's no token to set up.

## How it works

```
plant_diary/
├── config.json        App manifest (ingress, options schema)
├── Dockerfile         python:3.11-alpine image
├── server.py          Small HTTP server: plant data, photos, HA sensor reads, AI calls
├── fetch_assets.py    Downloads React + fonts into static/ at build time
├── index.html         Built page (generated)
├── app.js             Built app (generated)
├── translations/      Option labels shown in the HA UI
└── src/
    ├── app.jsx                The React app source
    ├── index.template.html    Page template
    └── build.py               Builds app.js + index.html, with light/dark palettes
```

- The server only answers requests coming through Home Assistant ingress, so
  the app is protected by your Home Assistant login and has no open LAN port.
- Plant data is stored in `/data/plants.json`, photos in `/data/photos/`.

### Building the page after editing `src/app.jsx`

Requires Python 3 and the TypeScript compiler (`npm install -g typescript`).

```bash
python plant_diary/src/build.py
```

This regenerates `plant_diary/app.js` and `plant_diary/index.html`. Commit both,
and bump `version` in `config.json` so Home Assistant offers the update.

## Built with AI

This project was written with AI assistance from Claude, Anthropic's AI model,
working alongside the author.

## License

[MIT](LICENSE)
