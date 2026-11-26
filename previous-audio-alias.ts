import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { encodeFNV64 } from './hoyo-voice-extractor/index.js'

type AliasVoice = {
  filename: string
  inGameFilename: string
  language: string
  transcription: string
  speaker: string
  talkRoleType: string
  talkRoleID?: string
  guid?: string
  voiceConfigs?: unknown
  metadataProvenance?: AudioAliasProvenance
}

export type AudioAliasProvenance = {
  method: 'identical-audio-current-authored-alias'
  previousResultSHA256: string
  historicalInGameFilename: string
  currentInGameFilenames: string[]
  currentAudioIDs: string[]
  wavSHA256: string
}

// Candidate ordering must never decide which speaker/text wins.
export const consistentAudioAlias = <T extends AliasVoice>(candidates: T[]) => {
  const first = candidates[0]
  if (!first || (!first.transcription && !first.speaker)) return undefined
  return candidates.every(candidate =>
    candidate.language === first.language && candidate.transcription === first.transcription &&
    candidate.speaker === first.speaker && candidate.talkRoleType === first.talkRoleType &&
    candidate.talkRoleID === first.talkRoleID && candidate.guid === first.guid &&
    JSON.stringify(candidate.voiceConfigs) === JSON.stringify(first.voiceConfigs)
  ) ? first : undefined
}

export const restorePreviousAudioAliases = async <T extends AliasVoice>(voices: Record<string, T>, previousPath: string) => {
  const previousBytes = await readFile(previousPath)
  const previous = JSON.parse(previousBytes.toString('utf8')) as Record<string, T>
  const previousResultSHA256 = createHash('sha256').update(previousBytes).digest('hex')
  const filenameKey = (voice: AliasVoice) => `${voice.language}\0${voice.inGameFilename.split('\\').at(-1)?.toLowerCase()}`
  const candidates = new Map<string, T[]>()
  for (const voice of Object.values(voices)) {
    if (!voice.inGameFilename || !voice.language) continue
    if (`${encodeFNV64(voice.inGameFilename)}.wav` !== basename(voice.filename)) continue
    const key = filenameKey(voice)
    candidates.set(key, [...(candidates.get(key) ?? []), voice])
  }
  const hashes = new Map<string, string>()
  const digest = async (path: string) => {
    if (hashes.has(path)) return hashes.get(path)!
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk)
    const value = hash.digest('hex')
    hashes.set(path, value)
    return value
  }
  let restored = 0
  for (const [id, voice] of Object.entries(voices)) {
    // Only restore prior annotations lost completely in this export.
    if (voice.inGameFilename || voice.language || voice.transcription || voice.speaker) continue
    const old = previous[id]
    if (!old?.inGameFilename || !old.language || (!old.transcription && !old.speaker)) continue
    if (!old.inGameFilename.startsWith(`${old.language}\\`) || `${encodeFNV64(old.inGameFilename)}.wav` !== id) continue
    const possible = candidates.get(filenameKey(old)) ?? []
    if (!possible.length) continue
    const wavSHA256 = await digest(voice.filename)
    const matching = [] as T[]
    for (const candidate of possible) {
      if (await digest(candidate.filename) === wavSHA256) matching.push(candidate)
    }
    const current = consistentAudioAlias(matching)
    if (!current) continue
    voices[id] = {
      ...current,
      filename: voice.filename,
      inGameFilename: old.inGameFilename,
      metadataProvenance: {
        method: 'identical-audio-current-authored-alias', previousResultSHA256,
        historicalInGameFilename: old.inGameFilename,
        currentInGameFilenames: matching.map(candidate => candidate.inGameFilename).sort(),
        currentAudioIDs: matching.map(candidate => basename(candidate.filename)).sort(),
        wavSHA256
      }
    }
    restored++
  }
  return restored
}
