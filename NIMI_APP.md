# Cboard AAC

Cboard AAC is an open-source Augmentative and Alternative Communication (AAC) communication board adapted for Nimi from [Cboard](https://github.com/cboard-org/cboard) (GPL-3.0). It lets people with speech and language impairments build phrases from pictograms and speak them aloud immediately with zero sign-in required.

## Get Started Immediately

1. Tap pictograms on the home communication board (such as **Yes**, **No**, **Food**, **Drinks**, or **Emotions**) to build a phrase in the top output bar.
2. Tap the output bar to speak the phrase aloud using your device's built-in Web Speech voice—100% offline in Guest Preview.
3. Click the padlock icon in the top bar to unlock caregiver editing mode, where you can add or edit tiles, rearrange boards, switch languages, or import and export Open Board Format (`.obf` / `.obz`) and Cboard JSON backups.

## Optional Nimi AI Capabilities

Connect your Nimi PC in Nimi Center to unlock optional on-demand AI workflows without leaving the communication board:

- **AI Sentence Expander (`composer` slot, required for AI features):** Turn telegraphic pictogram sequences (for example, `I want water please`) into natural, polite, child-friendly, or urgent spoken sentences in the active language, with live streaming and one-tap speech.
- **Caregiver AI Board Builder (`composer` slot):** Describe any daily routine or scenario (such as *Morning Routine*, *Doctor Visit*, or *Classroom*), generate a complete pictogram board automatically matched against the built-in offline Mulberry symbol library, and open it immediately.
- **Neural Voice (`speech` slot, optional):** Speak pictogram phrases and expanded sentences using a neural text-to-speech voice configured in Nimi Center. When disconnected or unset, Cboard automatically falls back to your browser's Web Speech API.
- **Custom Pictogram Generator (`pictogram` slot, optional):** Generate custom tile illustrations directly inside the Tile Editor or AI Board Builder when a specific person, object, or routine is not in the symbol library.

## Data & Privacy

- **Guest Preview isolation:** Before connecting to Nimi, all custom boards, tiles, and settings stay strictly in your local browser storage (IndexedDB). No remote Cboard cloud login, analytics, or third-party telemetry is sent.
- **Nimi PC Managed Storage:** When connected to your Nimi PC, you can save and load your custom boards and saved phrases (`cboard/v1/boards.json` and binary tile assets) in Nimi PC managed storage. Existing guest edits are never merged silently—you will be prompted explicitly once before importing guest boards.
- **Sign-out cleanup:** Disconnecting or revoking access immediately cancels active AI requests and clears authenticated in-memory caches.

## Known Limits & Help

- Offline bundled assets include the Mulberry, Cboard, and core ARASAAC symbol packs; online ARASAAC and Global Symbols search requires network connectivity.
- Camera-based MediaPipe blink switching is not bundled in the compact Nimi package; keyboard/switch scanning remains available in Settings.
- Report issues or get help at [github.com/nimiplatform/cboard/issues](https://github.com/nimiplatform/cboard/issues). Upstream project documentation is at [github.com/cboard-org/cboard](https://github.com/cboard-org/cboard).
