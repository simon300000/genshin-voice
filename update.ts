import { join, basename, relative } from 'path'
import { copyFile, writeFile } from 'fs/promises'
import { packageLanguage, reminderHashes, beyondVoiceSwitch, currentVoiceFormat, currentVoiceArgument, currentTalkDialogs, selectAvatarVoiceRows, avatarSpeakerLabel, type CurrentTalk } from './voice-schema.js'
import { restorePreviousAudioAliases, type AudioAliasProvenance } from './previous-audio-alias.js'

import { encodeFNV64, findJSON, findWAV, readJSON, readJSONs, readTextMap, updateStats, copyReadme } from './hoyo-voice-extractor/index.js'

const TEXT_MAP_MAP = {
  // Medium maps provide newer game records.  The ordinary maps are applied
  // last because they are the canonical source for their overlapping hashes.
  'Chinese': ['TextMap_MediumCHS.json', 'TextMapCHS.json'],
  'English(US)': ['TextMap_MediumEN.json', 'TextMapEN.json'],
  'Japanese': ['TextMap_MediumJP.json', 'TextMapJP.json'],
  'Korean': ['TextMap_MediumKR.json', 'TextMapKR.json']
} as const

// Reminder data refers to a separate, game-authored Medium TextMap.  Keep it
// separate so duplicate hash keys never replace ordinary dialog text.
const REMINDER_TEXT_MAP_MAP = {
  'Chinese': 'TextMap_MediumCHS.json',
  'English(US)': 'TextMap_MediumEN.json',
  'Japanese': 'TextMap_MediumJP.json',
  'Korean': 'TextMap_MediumKR.json'
} as const

const LANGUAGES = Object.keys(TEXT_MAP_MAP) as Array<keyof typeof TEXT_MAP_MAP>

const RESULT_PATH = process.env.VOICE_RESULT_PATH || join(import.meta.dirname, 'result')
const WAV_PATH = join(RESULT_PATH, 'wav')
const RESULT_JSON_PATH = process.env.VOICE_RESULT_PATH ? join(RESULT_PATH, 'result.json') : 'result.json'
const README_PATH = process.env.VOICE_RESULT_PATH ? join(RESULT_PATH, 'README.md') : 'readme.md'

const voiceMap = {} as Record<string, Voice>
const dialogMap = new Map<number, Dialog>()
const npcMap = new Map<string, { nameTextMapHash: number, alias: string, avatarID: number }>()
const normalizeVoiceName = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')
const normalizeSpeaker = (value: string) => value.replaceAll('"', '')

const convertOldVoice = (oldVoice: OldVoice | GoodVoice): GoodVoice => {
  if ('guid' in oldVoice) {
    return oldVoice
  } else if ('Guid' in oldVoice) {
    const { Guid, GameTrigger, ParentID, SourceNames, ...rest } = oldVoice
    return {
      guid: Guid,
      gameTrigger: GameTrigger,
      parentID: ParentID,
      sourceNames: SourceNames,
      ...rest
    }
  }
  return oldVoice
}

const readVoiceMap = async (maps: VoiceMap) => {
  const voiceMaps = Object.values(maps).filter(v => typeof v !== 'string') as (OldVoice | GoodVoice)[]
  for (const voice of voiceMaps.map(convertOldVoice)) {
    if ('sourceNames' in voice) {
      const { guid, gameTrigger, gameTriggerArgs = 0, sourceNames = [] } = voice
      for (const { sourceFileName, avatarName } of sourceNames) {
        for (const language of LANGUAGES) {
          const fileName = `${language}\\${sourceFileName}`
          const hash = encodeFNV64(fileName)
          const wavName = `${hash}.wav`
          const voiceData = voiceMap[wavName]
          if (voiceData) {
            voiceData.inGameFilename = fileName
            voiceData.language = language
            voiceData.guid = voiceData.guid || guid
            voiceMap[wavName].voiceConfigs.push({ gameTrigger, gameTriggerArgs, avatarName })
          }
        }
      }
    }
  }
}

// Recent game data stores most voice entries in BinOutput/Voice/Items with
// obfuscated field names instead of the public `sourceNames` shape above.
// The fields below are the decoded equivalents of sourceFileName, trigger,
// and trigger argument in the current client data.
const readObfuscatedVoiceMap = async (maps: ObfuscatedVoiceMap) => {
  for (const voice of Object.values(maps)) {
    if (!voice || typeof voice !== 'object' || !Array.isArray(voice.BCNMCOBNGJB)) {
      continue
    }
    const { BNCPBCFLDNL, IEIJJNGJDID } = voice
    if (!Number.isInteger(BNCPBCFLDNL) || !isGameTrigger(IEIJJNGJDID)) {
      continue
    }
    const gameTriggerArgs = BNCPBCFLDNL as number
    const gameTrigger = IEIJJNGJDID
    for (const source of voice.BCNMCOBNGJB) {
      const sourceFileName = source.KFPDDPCDHJO
      if (typeof sourceFileName !== 'string' || !sourceFileName.endsWith('.wem')) {
        continue
      }
      for (const language of LANGUAGES) {
        const wavName = `${encodeFNV64(`${language}\\${sourceFileName}`)}.wav`
        const voiceData = voiceMap[wavName]
        if (!voiceData) {
          continue
        }
        voiceData.inGameFilename ||= `${language}\\${sourceFileName}`
        voiceData.language ||= language
        if (!voiceData.voiceConfigs.some(config => config.gameTrigger === gameTrigger && config.gameTriggerArgs === gameTriggerArgs)) {
          voiceData.voiceConfigs.push({ gameTrigger, gameTriggerArgs, avatarName: '' })
        }
      }
    }
  }
}

// Additional obfuscated voice config formats found in Voice/Items/.
// Each uses different field names for the same logical structure:
//   source array → sourceFileName, trigger type, trigger args, guid
const readNewVoiceFormats = async (maps: NewFormatVoiceMap) => {
  const formats = [
    currentVoiceFormat,
    { array: 'BOICINMJKCP', file: 'IKNGALOCDCK', trigger: 'PKPBCKFKHEE', args: 'MHDDLMLPIBB', guid: 'AIFHPAAHJOC' },
    { array: 'JKDJFGBGOEB', file: 'DCIHFJLBLAP', trigger: 'BHOKINENJBN', args: 'MEDGFBMLDDK', guid: 'ABAEBGLPCIK' },
    { array: 'NEJBKIJIBHJ', file: 'NKPOOPONEHG', trigger: 'JOMDCMBGNMB', args: 'BKGHEBIGJNC', guid: 'DPNKFDDEGNE' },
    { array: 'JKHGLBHOKIC', file: 'BJDAJEKPCFP', trigger: 'HPIPCKOOMLL', args: 'HEKJMGHIJBM', guid: 'OABIOOILAJO' },
    { array: 'LANPKDLFAEG', file: 'CGDCGMHJCIF', trigger: 'KICAJHAAJMH', args: 'BBHPPDMPJFF', guid: 'FGIDILJCIHE' }
  ] as const
  for (const voice of Object.values(maps)) {
    if (!voice || typeof voice !== 'object') continue
    for (const { array, file, trigger, args, guid } of formats) {
      const sourceList = (voice as Record<string, unknown>)[array]
      if (!Array.isArray(sourceList)) continue
      const triggerVal = (voice as Record<string, unknown>)[trigger]
      // 7.1 omits zero-valued arguments, including authored AnimatorEvent records.
      const argsVal = array === currentVoiceFormat.array ? currentVoiceArgument(voice) : (voice as Record<string, unknown>)[args]
      if (!isGameTrigger(triggerVal) || !Number.isInteger(argsVal)) continue
      const gameTriggerArgs = argsVal as number
      const gameTrigger = triggerVal
      const guidVal = (voice as Record<string, unknown>)[guid]
      for (const source of sourceList) {
        if (!source || typeof source !== 'object') continue
        const sourceFileName = (source as Record<string, unknown>)[file]
        if (typeof sourceFileName !== 'string' || !sourceFileName.endsWith('.wem')) continue
        for (const language of LANGUAGES) {
          const wavName = `${encodeFNV64(`${language}\\${sourceFileName}`)}.wav`
          const voiceData = voiceMap[wavName]
          if (!voiceData) continue
          voiceData.inGameFilename ||= `${language}\\${sourceFileName}`
          voiceData.language ||= language
          voiceData.guid ||= typeof guidVal === 'string' ? guidVal : ''
          if (!voiceData.voiceConfigs.some(config => config.gameTrigger === gameTrigger && config.gameTriggerArgs === gameTriggerArgs)) {
            voiceData.voiceConfigs.push({ gameTrigger, gameTriggerArgs, avatarName: '' })
          }
        }
      }
    }
  }
}

const isGameTrigger = (value: unknown): value is GameTrigger =>
  value === 'Fetter' || value === 'Dialog' || value === 'Card' || value === 'DungeonReminder'
  || value === 'Costume' || value === 'JoinTeam' || value === 'Gacha' || value === 'WeatherMonologue'
  || value === 'AnimatorEvent'

const readTalk = async (talk: Talk | ObfuscatedTalk | NewObfuscatedTalk | CurrentTalk | {}) => {
  if ('dialogList' in talk) {
    for (const { id, ...dialog } of talk.dialogList) {
      dialogMap.set(id, { id, ...dialog, talkRole: { ...dialog.talkRole, type: dialog.talkRole.type ?? 'TALK_ROLE_NONE' } })
    }
  } else if ('PCIAMAFDDAA' in talk) {
    for (const dialog of currentTalkDialogs(talk)) {
      dialogMap.set(dialog.id, {
        ...dialog,
        talkAssetPath: '', talkAssetPathAlter: '', talkAudioName: '',
        actionBefore: '', actionWhile: '', actionAfter: '', optionIcon: ''
      })
    }
  } else if ('GDDPNNHLGBL' in talk) {
    for (const dialog of talk.GDDPNNHLGBL) {
      const roleID = dialog.EENIFNIGHCH._roleId
      dialogMap.set(dialog.ANKFNLMKOII, {
        id: dialog.ANKFNLMKOII,
        nextDialogs: dialog.OMAHHDBCAPB || [],
        talkRole: {
          type: dialog.EENIFNIGHCH._type,
          id: roleID ? String(roleID) : undefined,
          _id: dialog.EENIFNIGHCH._id || undefined
        },
        talkContentTextMapHash: dialog.DMIFDJDEFAL,
        talkRoleNameTextMapHash: dialog.GBLIAGAIAAK || undefined,
        talkAssetPath: '',
        talkAssetPathAlter: '',
        talkAudioName: '',
        actionBefore: '',
        actionWhile: '',
        actionAfter: '',
        optionIcon: ''
      })
    }
  } else if ('PFALHAKIILD' in talk) {
    for (const dialog of talk.PFALHAKIILD) {
      const roleID = dialog.LFGCLNLPAPB._roleId
      dialogMap.set(dialog.OIFGMOHKPOI, {
        id: dialog.OIFGMOHKPOI,
        nextDialogs: dialog.KMLAFCBMFEI || [],
        talkRole: {
          type: dialog.LFGCLNLPAPB._type,
          id: roleID ? String(roleID) : undefined,
          _id: dialog.LFGCLNLPAPB._id || undefined
        },
        talkContentTextMapHash: dialog.OACNIBLFFDI,
        talkRoleNameTextMapHash: dialog.ACCOJJPKFCN || undefined,
        talkAssetPath: '',
        talkAssetPathAlter: '',
        talkAudioName: '',
        actionBefore: '',
        actionWhile: '',
        actionAfter: '',
        optionIcon: ''
      })
    }
  }
}

// DialogExcelConfigData is the authoritative index for all dialog IDs.  Talk
// files only contain the subset that is loaded by individual quest assets.
const readDialogExcel = (dialogs: DialogExcelConfig) => {
  for (const { GFLDJMJKIKE: id, ...dialog } of dialogs) {
    // Quest Talk assets carry the exact runtime record when present.  The
    // global Excel index is only a fallback for IDs absent from those assets.
    if (Number.isInteger(id) && !dialogMap.has(id)) {
      dialogMap.set(id, { id, ...dialog })
    }
  }
}

const readNPCJSON = async (filePath: string) => {
  const json = await readJSON<NPCConfig>(filePath)
  for (const npc of json) {
    const { nameTextMapHash, alias, avatarID, id } = npc
    npcMap.set(String(id), { nameTextMapHash, alias, avatarID })
  }
}

console.log('Reading result/wav...')

const wavs = (await findWAV(WAV_PATH)).sort((left, right) =>
  basename(left).localeCompare(basename(right)) || left.localeCompare(right)
)

for (const wav of wavs) {
  voiceMap[basename(wav)] = {
    inGameFilename: '',
    filename: wav,
    language: '',
    transcription: '',
    speaker: '',
    talkRoleType: '',
    talkRoleID: '',
    guid: '',
    voiceConfigs: []
  }
}

console.log(Object.keys(voiceMap).length, 'wavs found')

console.log('Reading GenshinData/BinOutput/Voice...')

const voiceJSON = await findJSON('GenshinData/BinOutput/Voice')
const voiceMaps = await readJSONs<VoiceMap>(voiceJSON)
voiceMaps.forEach(readVoiceMap)

console.log('Reading GenshinData/BinOutput/Voice/Items...')

const obfuscatedVoiceJSON = await findJSON('GenshinData/BinOutput/Voice/Items')
const obfuscatedVoiceMaps = await readJSONs<ObfuscatedVoiceMap>(obfuscatedVoiceJSON)
obfuscatedVoiceMaps.forEach(readObfuscatedVoiceMap)
obfuscatedVoiceMaps.forEach(readNewVoiceFormats)

console.log('Reading GenshinData/ExcelBinOutput/DialogExcelConfigData.json')

// DialogExcelConfigData is the authoritative index with ALL fields
// (talkContentTextMapHash, talkRoleNameTextMapHash, talkRole) in clear names.
// Read it FIRST so Talk files only supplement entries it doesn't cover.
readDialogExcel(await readJSON<DialogExcelConfig>('GenshinData/ExcelBinOutput/DialogExcelConfigData.json'))

console.log('Reading GenshinData/BinOutput/Talk...')

const talkJSON = await findJSON('GenshinData/BinOutput/Talk')
const talks = await readJSONs<Talk | ObfuscatedTalk | NewObfuscatedTalk | {}>(talkJSON)
talks.forEach(readTalk)

console.log('Reading GenshinData/TextMap...')
const textMaps = await readTextMap('GenshinData', TEXT_MAP_MAP)
const reminderTextMaps = await readTextMap('GenshinData', REMINDER_TEXT_MAP_MAP)

console.log('Reading NpcExcelConfigData.json')

await readNPCJSON('GenshinData/ExcelBinOutput/NpcExcelConfigData.json')

console.log('Reading AvatarExcelConfigData.json')

const avatarExcelConfigData = await readJSON<AvatarExcelConfig>('GenshinData/ExcelBinOutput/AvatarExcelConfigData.json')
const fettersExcelConfigData = await readJSON<FettersExcelConfig>('GenshinData/ExcelBinOutput/FettersExcelConfigData.json')
const voiceAvatars = selectAvatarVoiceRows(avatarExcelConfigData, new Set(fettersExcelConfigData.map(row => row.avatarId)))
const avatarExcelConfig = Object.fromEntries(voiceAvatars.map(({ id, nameTextMapHash, iconName }) => [iconName.replace('UI_AvatarIcon', 'ConfigAvatar'), { id, nameTextMapHash }]))
const avatarConfigKeys = Object.keys(avatarExcelConfig)
const avatarIdNameHashMap = Object.fromEntries(Object.values(avatarExcelConfig).map(({ id, nameTextMapHash }) => [id, nameTextMapHash]))
const avatarIdByEnglishName = new Map<string, number>()
const avatarNameMap = Object.fromEntries(avatarExcelConfigData.map(({ id, iconName }) => [id, iconName.replace('UI_AvatarIcon_', '')]))

console.log('Reading GenshinData/BinOutput/Avatar...')

const avatarConfigs = await Promise.all(avatarConfigKeys.map(async k => [k, await readJSON<AvatarConfig>(`GenshinData/BinOutput/Avatar/${k}.json`).catch(() => {
  console.log(`Failed to read ${k}.json`)
  return undefined as any as AvatarConfig
})] as const))
// TODO: Fix reader
const avatarConfigMap = Object.fromEntries(avatarConfigs.flatMap(([key, avatar]) => {
  const voiceSwitch = avatar?.audio?.voiceSwitch?.text
  return voiceSwitch ? [[voiceSwitch.toLowerCase(), key]] : []
}))
const avatarSpeakerNames = new Map<number, string>()
avatarIdByEnglishName.clear()
for (const [key, avatar] of Object.entries(avatarExcelConfig)) {
  const displayName = textMaps['English(US)'][avatar.nameTextMapHash]
  if (!displayName) continue
  const ambiguous = Object.values(avatarExcelConfig).filter(row => textMaps['English(US)'][row.nameTextMapHash] === displayName).length > 1
  const voiceSwitch = avatarConfigs.find(([configKey]) => configKey === key)?.[1]?.audio?.voiceSwitch?.text
  const label = avatarSpeakerLabel(displayName, voiceSwitch, ambiguous)
  avatarSpeakerNames.set(avatar.id, label)
  avatarIdByEnglishName.set(normalizeVoiceName(label), avatar.id)
}

// Most obfuscated Dialog records do not retain a talk-role ID.  Their source
// filename still has a stable `VO_<internal name>` directory, though.  Only
// use it when it resolves exactly to a game-provided display name.
const speakerNameMap = new Map<string, string>()
for (const name of Object.values(textMaps['English(US)'])) {
  if (/^[A-Za-z][A-Za-z .'-]{1,40}$/.test(name)) {
    speakerNameMap.set(normalizeVoiceName(name), name)
  }
}
for (const npc of npcMap.values()) {
  const name = textMaps['English(US)'][npc.nameTextMapHash]
  if (name && npc.alias) {
    speakerNameMap.set(normalizeVoiceName(npc.alias), name)
  }
}
for (const [voiceSwitch, avatar] of Object.entries(avatarConfigMap)) {
  const nameHash = avatarExcelConfig[avatar]?.nameTextMapHash
  const name = nameHash && avatarSpeakerNames.get(avatarExcelConfig[avatar].id)
  if (name) {
    speakerNameMap.set(normalizeVoiceName(voiceSwitch), name)
    // Also map the suffix of voice switch names so that bare directory
    // names like `VO_ayato` resolve to the avatar display name.
    const suffix = voiceSwitch.replace(/^Switch_/i, '')
    if (suffix && suffix.toLowerCase() !== voiceSwitch.toLowerCase()) {
      speakerNameMap.set(normalizeVoiceName(suffix), name)
    }
  }
}
// Some avatar configs have no voiceSwitch (e.g. Neuvillette).  Fall back
// to the config key suffix so that filenames like
// `vo_neuvillette_teamJoin_01.wem` still resolve to a display name.
for (const [key, avatarId] of Object.entries(avatarExcelConfig)) {
  const name = avatarSpeakerNames.get(avatarId.id)
  if (!name) continue
  const suffix = key.replace(/^ConfigAvatar_/i, '')
  if (suffix && suffix !== key) {
    speakerNameMap.set(normalizeVoiceName(suffix), name)
  }
}
// GCG character voice switches map monster/character card voices to
// display names (e.g. Switch_GCG_Abyss_Fire → "Abyss Lector: Fathomless Flames").
const gcgCharExcelConfigData = await readJSON<GCGCharExcelConfigData>('GenshinData/ExcelBinOutput/GCGCharExcelConfigData.json')
for (const { voiceSwitch, nameTextMapHash } of gcgCharExcelConfigData) {
  if (!voiceSwitch) continue
  const name = textMaps['English(US)'][nameTextMapHash]
  if (name) {
    speakerNameMap.set(normalizeVoiceName(voiceSwitch), name)
    const suffix = voiceSwitch.replace(/^Switch_/i, '')
    if (suffix && suffix.toLowerCase() !== voiceSwitch.toLowerCase()) {
      speakerNameMap.set(normalizeVoiceName(suffix), name)
    }
  }
}
// BeyondAvatarVoiceExcelConfigData maps non-playable character voice
// switches (e.g. Beyd_Boy_A) to display names.
const beyondAvatarVoice = await readJSON<BeyondAvatarVoiceConfig>('GenshinData/ExcelBinOutput/BeyondAvatarVoiceExcelConfigData.json')
for (const record of beyondAvatarVoice) {
  const { nameTextMapHash } = record
  const voiceSwitch = beyondVoiceSwitch(record)
  const name = textMaps['English(US)'][nameTextMapHash]
  if (name && voiceSwitch) {
    speakerNameMap.set(normalizeVoiceName(voiceSwitch), name)
  }
}
// MonsterDescribe and MonsterSpecialName provide display names for
// monster-type NPCs referenced in voice directories.
try {
  const monsterDescribe = await readJSON<MonsterDescribeConfig>('GenshinData/ExcelBinOutput/MonsterDescribeExcelConfigData.json')
  for (const { nameTextMapHash } of monsterDescribe) {
    const name = textMaps['English(US)'][nameTextMapHash]
    if (name) speakerNameMap.set(normalizeVoiceName(name), name)
  }
} catch { /* file may not exist in all data versions */ }
try {
  const monsterSpecialName = await readJSON<MonsterSpecialNameConfig>('GenshinData/ExcelBinOutput/MonsterSpecialNameExcelConfigData.json')
  for (const { specialNameTextMapHash } of monsterSpecialName) {
    const name = textMaps['English(US)'][specialNameTextMapHash]
    if (name) speakerNameMap.set(normalizeVoiceName(name), name)
  }
} catch { /* file may not exist in all data versions */ }

const speakerFromFilename = (filename: string) => {
  // Try the deepest VO_ directory first (e.g. VO_teamJoin/VO_neuvillette
  // should match "neuvillette" before falling back to "teamJoin").
  const matches = [...filename.matchAll(/\\VO_([^\\]+)/gi)]
  for (let i = matches.length - 1; i >= 0; i--) {
    const name = speakerNameMap.get(normalizeVoiceName(matches[i][1]))
    if (name) return name
  }
  // For filenames like vo_neuvillette_teamJoin_01.wem, also try the
  // first word after vo_/VO_ as a speaker hint.
  const filePart = filename.split('\\').pop() || ''
  const voFileMatch = filePart.match(/^vo_([a-z]+)/i)
  if (voFileMatch) {
    const name = speakerNameMap.get(normalizeVoiceName(voFileMatch[1]))
    if (name) return name
  }
  // Try CamelCase splitting for names like amenomaToogo → "Amenoma Tougo"
  for (const match of matches) {
    const raw = match[1]
    const split = raw.replace(/([a-z])([A-Z])/g, '$1 $2')
    if (split !== raw) {
      const name = speakerNameMap.get(normalizeVoiceName(split))
      if (name) return name
    }
  }
  return ''
}

console.log('Reading GenshinData/ExcelBinOutput/FettersExcelConfigData.json')

const fettersTextHashMap = Object.fromEntries(fettersExcelConfigData.map(({ voiceFile, avatarId, voiceFileTextTextMapHash }) => [`${voiceFile}_${avatarId}`, { voiceFileTextTextMapHash }]))

console.log('Reading GenshinData/ExcelBinOutput/GCGTalkDetailExcelConfigData.json')
const gcgTalkDetailExcelConfigData = await readJSON<GCGTalkDetailExcelConfigData>('GenshinData/ExcelBinOutput/GCGTalkDetailExcelConfigData.json')
const gcgTalkDetailExcelConfig = Object.fromEntries(gcgTalkDetailExcelConfigData.flatMap(({ talkContent, talkVoiceId, talkCharacterId }) => talkVoiceId.filter(id => id !== 0).map((talkVoiceId, i) => [talkVoiceId, { talkContent: talkContent[i], talkCharacterId: talkCharacterId[i] }])))

const gcgCharNameHashMap = Object.fromEntries(gcgCharExcelConfigData.filter(({ voiceSwitch }) => voiceSwitch).map(({ voiceSwitch, nameTextMapHash }) => [voiceSwitch.toLowerCase(), nameTextMapHash]))

console.log('Reading GenshinData/ExcelBinOutput/GCGTutorialTextExcelConfigData.json')
const gcgTutorialTextExcelConfigData = await readJSON<GCGTutorialTextExcelConfigData>('GenshinData/ExcelBinOutput/GCGTutorialTextExcelConfigData.json')
const gcgTutorialTextHashMap = Object.fromEntries(gcgTutorialTextExcelConfigData.filter(({ voiceTriggerId }) => voiceTriggerId).map(({ voiceTriggerId, commentTextMapHash }) => [voiceTriggerId as number, commentTextMapHash]))

console.log('Reading GenshinData/ExcelBinOutput/ReminderExcelConfigData.json')
const reminderExcelConfigData = await readJSON<ReminderExcelConfigData>('GenshinData/ExcelBinOutput/ReminderExcelConfigData.json')
const reminderTextHashMap = Object.fromEntries(reminderExcelConfigData.map(record => [record.id, reminderHashes(record)]))

console.log('Matching...')

for (const voice of Object.values(voiceMap)) {
  const { language, voiceConfigs } = voice
  voice.speaker ||= speakerFromFilename(voice.inGameFilename)
  if (!language) {
    continue
  }
  for (const { gameTrigger, gameTriggerArgs, avatarName } of voiceConfigs) {
    if (gameTrigger === 'Dialog') {
      const dialog = dialogMap.get(gameTriggerArgs)
      if (!dialog) {
        continue
      }
      const { talkContentTextMapHash: hash, talkRole: { type, id, _id }, talkRoleNameTextMapHash } = dialog
      const talkRoleID = id || _id || ''
      if (hash) {
        const text = textMaps[language][hash]
        if (text) {
          voice.transcription = text
        }
      }
      if (talkRoleNameTextMapHash) {
        voice.speaker = textMaps['English(US)'][talkRoleNameTextMapHash] || voice.speaker
      }
      if (type) {
        voice.talkRoleType = type
        if (type === 'TALK_ROLE_NPC') {
          const npc = npcMap.get(talkRoleID)
          if (npc) {
            const newSpeaker = textMaps['English(US)'][npc.nameTextMapHash]
              || avatarNameMap[npc.avatarID]
              || (!/^Npc\d+$/i.test(npc.alias) ? npc.alias : '')
            voice.speaker = newSpeaker || voice.speaker
          }
        }
      }
    }
    if (gameTrigger === 'Fetter') {
      const avatar = avatarConfigMap[avatarName.toLowerCase()]
      // Old records contain avatarName.  New records do not, but their source
      // directory can still resolve to one exact, official avatar display name.
      const avatarId = avatarExcelConfig[avatar]?.id || avatarIdByEnglishName.get(normalizeVoiceName(voice.speaker))
      const { nameTextMapHash, id = avatarId } = avatarExcelConfig[avatar] || avatarId && {
        id: avatarId,
        nameTextMapHash: avatarIdNameHashMap[avatarId]
      } || {}
      if (nameTextMapHash) {
        // TODO: Fix this
        const speaker = (id !== undefined && avatarSpeakerNames.get(id)) || textMaps['English(US)'][nameTextMapHash]
        if (speaker) {
          voice.speaker = speaker
        }
        const fetterTextHash = fettersTextHashMap[`${gameTriggerArgs}_${id}`]
        if (fetterTextHash) {
          const hash = fetterTextHash.voiceFileTextTextMapHash
          const text = textMaps[language][hash]
          if (text) {
            voice.transcription = text
          }
        }
      }
    }
    if (gameTrigger === 'Card') {
      if (avatarName) {
        const key = avatarName.toLowerCase()
        const avatar = avatarExcelConfig[avatarConfigMap[key]]
        const charNameHash = gcgCharNameHashMap[key] || avatar?.nameTextMapHash
        const charName = avatar && charNameHash === avatar.nameTextMapHash
          ? avatarSpeakerNames.get(avatar.id) : textMaps['English(US)'][charNameHash]
        if (charName) {
          voice.speaker = charName
        }
      }
      const talk = gcgTalkDetailExcelConfig[gameTriggerArgs]
      if (talk) {
        const { talkContent, talkCharacterId } = talk
        const text = textMaps[language][talkContent]
        voice.transcription = text
        const nameHash = avatarIdNameHashMap[talkCharacterId]
        const name = textMaps['English(US)'][nameHash]
        if (name) {
          voice.speaker = name
        }
      } else {
        const tutorialHash = gcgTutorialTextHashMap[gameTriggerArgs]
        if (tutorialHash) {
          const text = textMaps[language][tutorialHash]
          voice.transcription = text || voice.transcription
        }
      }
    }
    if (gameTrigger === 'DungeonReminder') {
      const reminder = reminderTextHashMap[gameTriggerArgs]
      if (reminder) {
        const { speakerTextMapHash, contentTextMapHash } = reminder
        if (typeof speakerTextMapHash !== 'number' || typeof contentTextMapHash !== 'number') {
          continue
        }
        // Medium TextMaps are the primary source for reminder text, but
        // many hashes only exist in the full TextMap.  Fall back to the
        // ordinary textMaps when reminderTextMaps has no entry.
        const speaker = reminderTextMaps['English(US)'][speakerTextMapHash]
          || textMaps['English(US)'][speakerTextMapHash]
        const content = reminderTextMaps[language][contentTextMapHash]
          || textMaps[language][contentTextMapHash]
        if (speaker) {
          voice.speaker = speaker
        }
        if (content) {
          voice.transcription = content
        }
      }
    }
  }
}

for (const voice of Object.values(voiceMap)) {
  voice.speaker = normalizeSpeaker(voice.speaker)
}

if (process.env.VOICE_PREVIOUS_RESULT_PATH) {
  const restored = await restorePreviousAudioAliases(voiceMap, process.env.VOICE_PREVIOUS_RESULT_PATH, process.env.VOICE_VERIFIED_WEM_PATH)
  console.log(`Restored ${restored} historical paths through identical audio with explicit provenance`)
}

// Alias recovery needs empty language fields to identify unmatched audio.
for (const voice of Object.values(voiceMap)) {
  voice.language ||= packageLanguage(relative(WAV_PATH, voice.filename), LANGUAGES)
}

console.log('Writing result.json')

await writeFile(RESULT_JSON_PATH, JSON.stringify(voiceMap))

if (process.env.VOICE_RESULT_PATH) await copyFile('readme.md', README_PATH)
await updateStats(voiceMap, README_PATH)

const metadata = Object.entries(voiceMap)
  .map(([, { filename, transcription, language, speaker, talkRoleType: speaker_type, voiceConfigs, inGameFilename, metadataProvenance }]) => {
    const [{ gameTrigger = '' } = {}] = voiceConfigs
    return JSON.stringify({
      filename,
      transcription,
      language,
      speaker,
      speaker_type,
      gameTrigger,
      inGameFilename,
      voiceConfigs,
      ...(metadataProvenance ? { metadataProvenance } : {})
    })
  })
  .join('\n')

await writeFile(join(RESULT_PATH, 'metadata.jsonl'), metadata)

const huggingfaceMetadata = `---
task_categories:
- audio-classification
- automatic-speech-recognition
- text-to-speech
language:
- zh
- en
- ja
- ko
pretty_name: Genshin Voice
---`

await copyReadme(README_PATH, join(RESULT_PATH, 'README.md'), huggingfaceMetadata)

type GameTrigger = 'Fetter' | 'Dialog' | 'Card' | 'DungeonReminder' | 'Costume' | 'JoinTeam' | 'Gacha' | 'WeatherMonologue' | 'AnimatorEvent'

type VoiceConfig = {
  gameTrigger: GameTrigger
  gameTriggerArgs: number
  avatarName: string
}

type Voice = {
  metadataProvenance?: AudioAliasProvenance
  inGameFilename: string
  filename: string
  language: typeof LANGUAGES[number] | ''
  transcription: string
  speaker: string
  talkRoleType: string
  talkRoleID: string
  guid: string
  voiceConfigs: VoiceConfig[]
}

type VoiceSource = {
  sourceFileName: string
  rate: number
  avatarName: string
  emotion: string
  gender?: 1 | 2
}

type OldVoice = {
  Guid: string
  playRate: number
  GameTrigger: GameTrigger
  gameTriggerArgs: number
  personalConfig: number
  ParentID: string
  SourceNames?: VoiceSource[]
}

type GoodVoice = {
  guid: string
  playRate: number
  gameTrigger: GameTrigger
  gameTriggerArgs: number
  personalConfig: number
  parentID: string
  sourceNames?: VoiceSource[]
}

type Dialog = {
  id: number
  nextDialogs: number[]
  talkRole: {
    type: string
    _id?: string
    id?: string
  }
  talkContentTextMapHash: number
  talkRoleNameTextMapHash?: number
  talkAssetPath: string
  talkAssetPathAlter: string
  talkAudioName: string
  actionBefore: string
  actionWhile: string
  actionAfter: string
  optionIcon: string
}

type Talk = {
  talkId: number
  dialogList: Dialog[]
}

type ObfuscatedTalk = {
  GDDPNNHLGBL: {
    ANKFNLMKOII: number
    DMIFDJDEFAL: number
    GBLIAGAIAAK: number
    OMAHHDBCAPB: number[]
    EENIFNIGHCH: {
      _id: string
      _roleId: number
      _type: string
    }
  }[]
}

type NewObfuscatedTalk = {
  PFALHAKIILD: {
    OIFGMOHKPOI: number
    KMLAFCBMFEI: number[]
    LFGCLNLPAPB: {
      _id: string
      _roleId: number
      _type: string
    }
    OACNIBLFFDI: number
    ACCOJJPKFCN: number
  }[]
}

type VoiceMap = Record<string, OldVoice | GoodVoice | string>

type ObfuscatedVoiceSource = {
  KFPDDPCDHJO?: string
}

type ObfuscatedVoice = {
  BCNMCOBNGJB?: ObfuscatedVoiceSource[]
  BNCPBCFLDNL?: number
  IEIJJNGJDID?: string
}

type ObfuscatedVoiceMap = Record<string, ObfuscatedVoice>

type NPC = {
  jsonName: string
  alias: string
  scriptDataPath: string
  luaDataPath: string
  dyePart: string
  billboardIcon: string
  templateEmotionPath: string
  actionIdList: string[]
  uniqueBodyId: number
  id: number
  avatarID: number
  nameTextMapHash: number
  prefabPathHash: number
  campID: number
  LODPatternName: string
}

type NPCConfig = NPC[]

type AvatarExcelConfig = {
  useType: 'AVATAR_ABANDON' | 'AVATAR_FORMAL'
  iconName: string
  id: number
  nameTextMapHash: number
}[]

type AvatarConfig = {
  audio: {
    voiceSwitch: {
      text: string
    }
  }
}

type FettersExcelConfig = {
  voiceFile: string
  avatarId: number
  voiceFileTextTextMapHash: number
}[]

type GCGTalkDetailExcelConfigData = {
  talkDetailId: number
  talkContent: number[]
  talkVoiceId: number[]
  talkCharacterId: number[]
  talkEmoji: string[]
}[]

type GCGCharExcelConfigData = {
  voiceSwitch: string
  nameTextMapHash: number
}[]

type GCGTutorialTextExcelConfigData = {
  id: number
  commentTextMapHash: number
  voiceTriggerId?: number
}[]

type ReminderExcelConfigData = {
  id: number
  BPKEKEBFEIG?: number
  POJENBHKMAD?: number
  KNLCFFIONAH?: number
  GBINHFPCCLJ?: number
  BDCNKAONHBH?: number
  HNDLKHJFLNF?: number
  contentTextMapHash?: number
  speakerTextMapHash?: number
}[]

type DialogExcelConfig = (Omit<Dialog, 'id'> & {
  GFLDJMJKIKE: number
})[]

// New obfuscated voice config formats found in Voice/Items/.
// Each format wraps the same logical fields under different obfuscated names.
type NewFormatVoiceMap = Record<string, Record<string, unknown>>

type BeyondAvatarVoiceConfig = {
  id: number
  KKLOIGKMBAD: number
  LNLKEAFOMKI?: string
  KAHPDPBMDLC?: string
  KJBBNGFMIBE?: string
  OLFPLDKBKDH?: string
  nameTextMapHash: number
}[]

type MonsterDescribeConfig = {
  nameTextMapHash: number
}[]

type MonsterSpecialNameConfig = {
  specialNameTextMapHash: number
}[]
