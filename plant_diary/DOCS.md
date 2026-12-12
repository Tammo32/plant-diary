# Plant Diary

Keep track of your household plants from inside Home Assistant: photos, notes,
watering history, live soil-moisture readings and optional AI plant
identification.

## Opening it

After starting the app, open **Plant Diary** from the Home Assistant sidebar.
It runs behind your normal Home Assistant login (ingress), so there is no extra
port, password or token to set up on each device.

## Configuration

| Option | Required | What it does |
|---|---|---|
| `anthropic_api_key` | No | Your own Anthropic API key, used only for **Identify with AI**. Leave it blank to use Plant Diary without AI. |
| `ai_model` | Yes | The Claude model used for identification. Default: `claude-sonnet-5-5`. |

Example:

```yaml
anthropic_api_key: "sk-ant-..."   # your own key, from console.anthropic.com
ai_model: claude-sonnet-5-5
```

The key is stored by Home Assistant in the app's options and is only read by the
app's server. It is never sent to the browser.

AI identification sends the plant photo to the Anthropic API and uses your
Anthropic account's credit.

## Moisture sensors

Link any numeric Home Assistant sensor that reports soil moisture as a
percentage. In the plant editor, type the entity ID or press **Browse** to pick
one. Readings refresh every 30 seconds. Plants without a sensor can use a manual
moisture value instead.

- 0–30% shows as **Thirsty**
- 31–65% shows as **Happy**
- above 65% shows as **Saturated**

## Your data

Plants and photos are stored in the app's own `/data` folder on your Home
Assistant host, so they are included in Home Assistant backups and shared by
every device and user that opens the app.
