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
  voiceConfigs?: { gameTrigger: string, gameTriggerArgs: number }[]
  metadataProvenance?: AudioAliasProvenance
}

type WemSource = { language: string, version: string, pck: string, offset: number, size: number, wemSHA256: string, manifestSHA256: string, pckMD5: string }
type WemEvidence = { previous: WemSource, current: WemSource, wavSHA256: string }

export type AudioAliasProvenance = {
  method: 'identical-wem-historical-annotation'
  previousResultSHA256: string
  historicalInGameFilename: string
} & WemEvidence | {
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

const dialogKey = (voice: AliasVoice) => {
  const config = voice.voiceConfigs?.[0]
  return voice.voiceConfigs?.length === 1 && config?.gameTrigger === 'Dialog' && config.gameTriggerArgs > 0
    ? `${voice.language}\0Dialog\0${config.gameTriggerArgs}` : undefined
}

export const restorePreviousAudioAliases = async <T extends AliasVoice>(voices: Record<string, T>, previousPath: string, verifiedWemPath?: string) => {
  const previousBytes = await readFile(previousPath)
  const previous = JSON.parse(previousBytes.toString('utf8')) as Record<string, T>
  const previousResultSHA256 = createHash('sha256').update(previousBytes).digest('hex')
  const evidence: { previousResultSHA256: string, entries: Record<string, WemEvidence> } | undefined =
    verifiedWemPath ? JSON.parse(await readFile(verifiedWemPath, 'utf8')) : undefined
  if (evidence && evidence.previousResultSHA256 !== previousResultSHA256) throw new Error('WEM evidence belongs to a different previous result')
  const lostDialogs = new Set<string>()
  for (const [id, voice] of Object.entries(voices)) {
    if (!voice.inGameFilename && previous[id]) {
      const key = dialogKey(previous[id])
      if (key) lostDialogs.add(key)
    }
  }
  const filenameKey = (voice: AliasVoice) => `${voice.language}\0${voice.inGameFilename.split('\\').at(-1)?.toLowerCase()}`
  const candidates = new Map<string, T[]>()
  for (const voice of Object.values(voices)) {
    if (!voice.inGameFilename || !voice.language) continue
    if (`${encodeFNV64(voice.inGameFilename)}.wav` !== basename(voice.filename)) continue
    const key = filenameKey(voice)
    candidates.set(key, [...(candidates.get(key) ?? []), voice])
    const dialog = dialogKey(voice)
    if (dialog && lostDialogs.has(dialog)) candidates.set(dialog, [...(candidates.get(dialog) ?? []), voice])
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
    const possible = new Set([...(candidates.get(filenameKey(old)) ?? []), ...(candidates.get(dialogKey(old) ?? '') ?? [])])
    const proof = evidence?.entries[id]
    if (!possible.size && !proof) continue
    const wavSHA256 = await digest(voice.filename)
    const matching = [] as T[]
    for (const candidate of possible) {
      if (await digest(candidate.filename) === wavSHA256) matching.push(candidate)
    }
    const current = consistentAudioAlias(matching)
    if (!matching.length && proof && !old.metadataProvenance && proof.wavSHA256 === wavSHA256 &&
        proof.previous.language === old.language && proof.current.language === old.language &&
        proof.previous.size > 0 && proof.previous.size === proof.current.size &&
        /^[0-9a-f]{64}$/.test(proof.previous.wemSHA256) && proof.previous.wemSHA256 === proof.current.wemSHA256 &&
        basename(voice.filename) === id && basename(old.filename) === id) {
      voices[id] = {
        ...old, filename: voice.filename,
        metadataProvenance: {
          method: 'identical-wem-historical-annotation', previousResultSHA256,
          historicalInGameFilename: old.inGameFilename, previous: proof.previous, current: proof.current, wavSHA256
        }
      }
      restored++
      continue
    }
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
