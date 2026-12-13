export function packageLanguage<T extends string>(relativeWav: string, languages: readonly T[]): T | '' {
  const [folder, file] = relativeWav.split(/[\\/]/)
  return file ? languages.find(language => language === folder) ?? '' : ''
}

type ReminderHashes = {
  BPKEKEBFEIG?: number
  POJENBHKMAD?: number
  KNLCFFIONAH?: number
  GBINHFPCCLJ?: number
  BDCNKAONHBH?: number
  HNDLKHJFLNF?: number
  contentTextMapHash?: number
  speakerTextMapHash?: number
}

// Confirmed against shared IDs in the 7.0 through 7.2 authored configs.
// Nullish fallback preserves explicit zero hashes and empty voice switches.
export const reminderHashes = (record: ReminderHashes) => ({
  contentTextMapHash: record.contentTextMapHash ?? record.BDCNKAONHBH ?? record.KNLCFFIONAH ?? record.BPKEKEBFEIG,
  speakerTextMapHash: record.speakerTextMapHash ?? record.HNDLKHJFLNF ?? record.GBINHFPCCLJ ?? record.POJENBHKMAD
})

export const beyondVoiceSwitch = (record: {
  LNLKEAFOMKI?: string
  KAHPDPBMDLC?: string
  KJBBNGFMIBE?: string
  OLFPLDKBKDH?: string
}) => record.OLFPLDKBKDH ?? record.KJBBNGFMIBE ?? record.KAHPDPBMDLC ?? record.LNLKEAFOMKI

export const currentVoiceFormat = {
  array: 'GLDBLKKLJHP', file: 'CFIKOCLOKGH', trigger: 'NLGBEEIGDJP',
  args: 'BMPENHIILJG', guid: 'OKAHIJCNNFM'
} as const

export const currentVoiceArgument = (record: { BMPENHIILJG?: number }) => record.BMPENHIILJG ?? 0

export const selectAvatarVoiceRows = <T extends { id: number, iconName: string, useType?: string }>(rows: T[], fetterAvatarIds: Set<number>) => {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    if (row.useType !== 'AVATAR_FORMAL') continue
    groups.set(row.iconName, [...(groups.get(row.iconName) ?? []), row])
  }
  return [...groups.values()].flatMap(group => {
    if (group.length === 1) return group
    const authoredVoices = group.filter(row => fetterAvatarIds.has(row.id))
    // UGC clones share icons with normal avatars but have no Fetter records.
    return authoredVoices.length === 1 ? authoredVoices : []
  })
}

export const avatarSpeakerLabel = (displayName: string, voiceSwitch: string | undefined, ambiguousDisplayName: boolean) =>
  ambiguousDisplayName && voiceSwitch ? voiceSwitch.replace(/^Switch_/i, '') : displayName

export type CurrentTalk = {
  PCIAMAFDDAA: {
    id: number
    KBPOBGFGLKN: { type?: string, id?: string }
    GLJCECCOEDP?: number[]
    LKECPJIFFEE?: number
    DPHNNJJCFAN?: number
  }[]
}

export const currentTalkDialogs = (talk: CurrentTalk) => talk.PCIAMAFDDAA.map(dialog => ({
  id: dialog.id,
  nextDialogs: dialog.GLJCECCOEDP ?? [],
  // All 1,541 shared records omitting type in 7.1 were TALK_ROLE_NONE in 7.0.
  talkRole: { ...dialog.KBPOBGFGLKN, type: dialog.KBPOBGFGLKN.type ?? 'TALK_ROLE_NONE' },
  talkContentTextMapHash: dialog.LKECPJIFFEE ?? 0,
  talkRoleNameTextMapHash: dialog.DPHNNJJCFAN
}))
