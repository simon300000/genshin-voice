import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { consistentAudioAlias, restorePreviousAudioAliases } from '../previous-audio-alias.js'
import { encodeFNV64 } from '../hoyo-voice-extractor/index.js'

const voice = { filename: 'new.wav', inGameFilename: 'Chinese\\new.wem', language: 'Chinese', transcription: '欢迎', speaker: 'Katheryne', talkRoleType: 'TALK_ROLE_NPC' }
test('identical audio with conflicting authored speakers or texts stays unresolved', () => {
  assert.equal(consistentAudioAlias([voice, { ...voice, speaker: 'Other speaker' }]), undefined)
  assert.equal(consistentAudioAlias([voice, { ...voice, transcription: 'Other text' }]), undefined)
  assert.equal(consistentAudioAlias([{ ...voice, guid: 'a' }, { ...voice, guid: 'b' }]), undefined)
  assert.equal(consistentAudioAlias([{ ...voice, voiceConfigs: [{ gameTriggerArgs: 1 }] }, { ...voice, voiceConfigs: [{ gameTriggerArgs: 2 }] }]), undefined)
  assert.equal(consistentAudioAlias([]), undefined)
})
test('consistent authored aliases preserve their metadata without selecting by order', () => {
  assert.equal(consistentAudioAlias([voice, { ...voice, filename: 'other.wav' }]), voice)
})

test('restoration requires historical FNV identity and exact current bytes, never stale speaker', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'voice-alias-test-'))
  try {
    const oldPath = 'Chinese\\legacy\\line.wem'
    const currentPath = 'Chinese\\current\\line.wem'
    const id = `${encodeFNV64(oldPath)}.wav`
    const oldFile = join(dir, id)
    const newFile = join(dir, `${encodeFNV64(currentPath)}.wav`)
    await writeFile(oldFile, 'identical test audio')
    await writeFile(newFile, 'identical test audio')
    const previous = join(dir, 'previous.json')
    await writeFile(previous, JSON.stringify({ [id]: { ...voice, inGameFilename: oldPath, speaker: 'Wrong old speaker' } }))
    const unresolved = { ...voice, filename: oldFile, inGameFilename: '', language: '', transcription: '', speaker: '', talkRoleType: '' }
    const current = { ...voice, filename: newFile, inGameFilename: currentPath }
    const voices = { [id]: unresolved, current }
    assert.equal(await restorePreviousAudioAliases(voices, previous), 1)
    assert.equal(voices[id].speaker, 'Katheryne')
    assert.equal(voices[id].inGameFilename, oldPath)
    assert.equal(voices[id].metadataProvenance.method, 'identical-audio-current-authored-alias')
    assert.equal(voices.current, current)
    await writeFile(newFile, 'different audio')
    voices[id] = unresolved
    assert.equal(await restorePreviousAudioAliases(voices, previous), 0)
    assert.equal(voices[id], unresolved)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
