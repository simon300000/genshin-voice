import assert from 'node:assert/strict'
import test from 'node:test'
import { packageLanguage, reminderHashes, beyondVoiceSwitch, currentVoiceFormat, currentVoiceArgument, currentTalkDialogs, selectAvatarVoiceRows, avatarSpeakerLabel } from '../voice-schema.js'

test('only the direct WAV package directory supplies missing language', () => {
  const languages = ['Chinese', 'Japanese', 'English(US)', 'Korean']
  assert.equal(packageLanguage('English(US)\\1234\\sample.wav', languages), 'English(US)')
  assert.equal(packageLanguage('Korean/sample.wav', languages), 'Korean')
  assert.equal(packageLanguage('unknown/Japanese/sample.wav', languages), '')
  assert.equal(packageLanguage('sample.wav', languages), '')
})

test('Reminder 1003 keeps the authored speaker and text through schema rotation', () => {
  const expected = { contentTextMapHash: 885979352, speakerTextMapHash: 2133775568 }
  for (const record of [
    { BPKEKEBFEIG: 885979352, POJENBHKMAD: 2133775568 },
    { KNLCFFIONAH: 885979352, GBINHFPCCLJ: 2133775568 },
    { BDCNKAONHBH: 885979352, HNDLKHJFLNF: 2133775568 },
    { contentTextMapHash: 885979352, speakerTextMapHash: 2133775568 }
  ]) assert.deepEqual(reminderHashes(record), expected)
})

test('current explicit zero and empty values do not fall back to stale fields', () => {
  assert.deepEqual(reminderHashes({ BDCNKAONHBH: 0, HNDLKHJFLNF: 0, KNLCFFIONAH: 1, GBINHFPCCLJ: 2 }),
    { contentTextMapHash: 0, speakerTextMapHash: 0 })
  assert.equal(beyondVoiceSwitch({ KJBBNGFMIBE: '', KAHPDPBMDLC: 'Switch_Beyd_Boy_A' }), '')
  assert.deepEqual(reminderHashes({ contentTextMapHash: 0, speakerTextMapHash: 0, BDCNKAONHBH: 1, HNDLKHJFLNF: 2 }),
    { contentTextMapHash: 0, speakerTextMapHash: 0 })
  assert.equal(beyondVoiceSwitch({ OLFPLDKBKDH: '', KJBBNGFMIBE: 'Switch_Beyd_Boy_A' }), '')
  assert.deepEqual(reminderHashes({}), { contentTextMapHash: undefined, speakerTextMapHash: undefined })
})

test('Beyond avatar 1 resolves the same authored switch in all supported versions', () => {
  for (const key of ['LNLKEAFOMKI', 'KAHPDPBMDLC', 'KJBBNGFMIBE', 'OLFPLDKBKDH']) {
    assert.equal(beyondVoiceSwitch({ [key]: 'Switch_Beyd_Boy_A' }), 'Switch_Beyd_Boy_A')
  }
})

test('7.1 authored voice record resolves filename, trigger and dialog identity', () => {
  const record = {
    GLDBLKKLJHP: [{ CFIKOCLOKGH: 'VO_AQ\\VO_dainsleif\\vo_SZAQ004_1_dainsleif_04.wem' }],
    NLGBEEIGDJP: 'Dialog', BMPENHIILJG: 80030105,
    OKAHIJCNNFM: '01d64f51-fff6-48ec-ba20-c8d723625816'
  }
  assert.equal(record[currentVoiceFormat.array][0][currentVoiceFormat.file], 'VO_AQ\\VO_dainsleif\\vo_SZAQ004_1_dainsleif_04.wem')
  assert.equal(record[currentVoiceFormat.trigger], 'Dialog')
  assert.equal(record[currentVoiceFormat.args], 80030105)
})

test('7.1 Quest 100013 preserves explicit speaker name and runtime role', () => {
  assert.deepEqual(currentTalkDialogs({ PCIAMAFDDAA: [{
    id: 10001306, KBPOBGFGLKN: { id: '10200', type: 'TALK_ROLE_NPC' },
    LKECPJIFFEE: 2751195889, DPHNNJJCFAN: 1231637290, GLJCECCOEDP: [10001307]
  }] }), [{
    id: 10001306, talkRole: { id: '10200', type: 'TALK_ROLE_NPC' },
    talkContentTextMapHash: 2751195889, talkRoleNameTextMapHash: 1231637290, nextDialogs: [10001307]
  }])
})

test('7.1 AnimatorEvent omitted zero argument remains a valid voice record', () => {
  assert.equal(currentVoiceArgument({}), 0)
  assert.equal(currentVoiceArgument({ BMPENHIILJG: 0 }), 0)
  assert.equal(currentVoiceArgument({ BMPENHIILJG: 80030105 }), 80030105)
})

test('7.1 omitted role type means NONE and preserves explicit NPC/player types', () => {
  const rows = currentTalkDialogs({ PCIAMAFDDAA: [
    { id: 401262901, KBPOBGFGLKN: { id: '' } },
    { id: 2, KBPOBGFGLKN: { id: '1005', type: 'TALK_ROLE_NPC' } },
    { id: 3, KBPOBGFGLKN: { id: '', type: 'TALK_ROLE_PLAYER' } }
  ] })
  assert.deepEqual(rows.map(row => row.talkRole.type), ['TALK_ROLE_NONE', 'TALK_ROLE_NPC', 'TALK_ROLE_PLAYER'])
})

test('shared avatar icons select the unique authored Fetter identity, not last UGC clone', () => {
  const primary = { id: 10000005, iconName: 'UI_AvatarIcon_PlayerBoy', useType: 'AVATAR_FORMAL' }
  const clone = { ...primary, id: 10000998 }
  assert.deepEqual(selectAvatarVoiceRows([primary, clone], new Set([primary.id])), [primary])
  assert.deepEqual(selectAvatarVoiceRows([clone, primary], new Set([primary.id])), [primary])
  assert.deepEqual(selectAvatarVoiceRows([primary, clone], new Set([primary.id, clone.id])), [])
  assert.deepEqual(selectAvatarVoiceRows([primary, clone], new Set()), [])
  assert.equal(avatarSpeakerLabel('Traveler', 'Switch_Hero', true), 'Hero')
  assert.equal(avatarSpeakerLabel('Traveler', 'Switch_Heroine', true), 'Heroine')
  assert.equal(avatarSpeakerLabel('Hu Tao', 'Switch_Hutao', false), 'Hu Tao')
})
