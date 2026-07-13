# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

See also: `../CLAUDE.md` for the monorepo-wide architecture, shared pipeline pattern, and hoyo-voice-extractor API reference.

## Commands

```bash
npm run build          # tsc -b (type-check) + build native extractor tools (CMake)
npm run export         # Stage 1: unpack PCK archives → WAV (runs index.js)
npm run update         # Stage 2: annotate WAVs with game data (runs update.js)
python3 parquet.py     # Stage 3: upload dataset to Hugging Face
```

## Project-specific details

- Hugging Face dataset: `simon3000/genshin-voice`
- Audio source: `AudioAssets/` (gitignored, user-provided `.pck` files)
- Game data: `GenshinData/` submodule (shallow clone of `Dimbreath/animegamedata2` from GitLab)
- Output: `result/` (wavs, `result.json`, `metadata.jsonl`, `README.md`)

### index.ts

Trivial entry point — reads `VOICE_SOURCE_PATH` (default `AudioAssets/`) and `VOICE_RESULT_PATH` (default `result/`), then delegates entirely to `unpackPCKs` from the shared library.

### update.ts — annotation pipeline

The core of this project. Cross-references extracted `.wav` files against Genshin Impact game data configs via **FNV-1 64-bit hashing** of `{language}\{sourceFileName}` paths.

**4 game trigger types** (the only ones recognized):
| Trigger | Source data | What it matches |
|---------|-------------|-----------------|
| `Dialog` | `BinOutput/Talk/*.json` + `ExcelBinOutput/DialogExcelConfigData.json` | Quest/story dialogue text + speaker |
| `Fetter` | `BinOutput/Voice/*.json` + `ExcelBinOutput/FettersExcelConfigData.json` | Character friendship voice lines |
| `Card` | `ExcelBinOutput/GCGTalkDetailExcelConfigData.json` + GCG char/tutorial configs | Genius Invokation TCG card voice lines |
| `DungeonReminder` | `ExcelBinOutput/ReminderExcelConfigData.json` | Dungeon tutorial/reminder voice lines |

**Two voice config formats** coexist because game data evolved:
1. **Old (public) format**: `BinOutput/Voice/*.json` — fields like `sourceNames[].sourceFileName`, `gameTrigger`, `guid`
2. **Obfuscated format**: `BinOutput/Voice/Items/*.json` — randomized field names (`BCNMCOBNGJB` = source list, `KFPDDPCDHJO` = filename, `IEIJJNGJDID` = trigger, `BNCPBCFLDNL` = trigger args)

Talk dialogs also have both old (`dialogList`) and obfuscated (`GDDPNNHLGBL`) formats.

**Speaker resolution** happens in this priority order:
1. Dialog `talkRole` → NPC name (from `NpcExcelConfigData.json`) or avatar name
2. Filename `VO_<name>` directory → matched against known speaker names
3. Avatar config `voiceSwitch` → avatar display name
4. Fetter/GCG-specific lookups

**TextMap layers**: Two layers per language. "Medium" TextMaps (`TextMap_Medium{CHS,EN,JP,KR}.json`) are applied first as they contain newer records; ordinary TextMaps are applied last as the canonical source for overlapping hashes. DungeonReminder text uses only Medium maps.

### baseline-update.ts

A simplified variant of `update.ts` that omits Medium TextMaps, Card trigger, DungeonReminder trigger, and obfuscated dialog handling. Used to compare annotation quality between the full pipeline and a baseline approach. Outputs to `result-before.json` / `result/metadata-before.jsonl`.

### Environment variables

| Variable | Default | Used by |
|----------|---------|---------|
| `VOICE_SOURCE_PATH` | `AudioAssets/` | `index.ts` |
| `VOICE_RESULT_PATH` | `result/` | `index.ts`, `update.ts` |

### Output schema (metadata.jsonl)

One JSON object per line:
```json
{"filename": "wavs/00/00/00002c62b8aea22a.wav", "transcription": "...", "language": "English(US)", "speaker": "Paimon", "speaker_type": "TALK_ROLE_NPC", "gameTrigger": "Dialog", "inGameFilename": "VO_...", "voiceConfigs": [...]}
```

The full voice map with all match data is written to `result.json`.

## macOS Whisper Evidence

Only on macOS running Apple Silicon, use `mlx-whisper` for local ASR audits
instead of the PyTorch/OpenAI Whisper MPS path. This is a macOS-only rule;
other platforms should keep using their appropriate existing Whisper runtime.
Use the model exactly as
`mlx-community/whisper-large-v3-turbo`; keep the default Hugging Face download
address and cache behavior, and do not set `HF_ENDPOINT` or a model mirror.
Network proxy variables are acceptable when required. If the default Xet
transfer stalls behind a proxy, `HF_HUB_DISABLE_XET=1` may be used because it
changes only the transfer backend, not the download address.

For isolated Chinese WAV checks, use `language="zh"`, `temperature=0.0`, and
`condition_on_previous_text=False`. Run many files in one Python process so
the MLX model is loaded only once. Whisper output is evidence for finding or
rejecting associations only: never copy it directly into final metadata.
Final transcription and speaker values must still be supported by game config
or TextMap evidence; leave uncertain fields blank.

### Stats

`updateStats` (from the shared library) replaces content between `<!-- STATS -->` and `<!-- STATS_END -->` markers in `readme.md`. The same stats are copied into `result/README.md` with Hugging Face frontmatter by `copyReadme`.
