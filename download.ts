import { stat } from 'fs/promises'
import { join } from 'path'
import { execFile, spawn } from 'child_process'
import { promisify } from 'util'

const root = import.meta.dirname
const dataPath = join(root, 'GenshinData')
const downloader = join(root, 'HoyoDown', process.platform === 'win32' ? 'hoyodown.exe' : 'hoyodown')
const outputPath = process.env.VOICE_SOURCE_PATH || join(root, 'AudioAssets')
const execFileAsync = promisify(execFile)
const dryRun = process.argv.includes('--dry-run')

const packages = [
  'zh-cn',
  'en-us',
  'ja-jp',
  'ko-kr'
] as const

const run = (command: string, args: string[]) => new Promise<void>((resolveRun, reject) => {
  const child = spawn(command, args, { stdio: 'inherit' })
  child.once('error', reject)
  child.once('exit', code => code === 0 ? resolveRun() : reject(new Error(`${command} exited with code ${code ?? 'unknown'}`)))
})

const commitSubject = await (async () => {
  try {
    const { stdout } = await execFileAsync('git', ['-C', dataPath, 'log', '-1', '--format=%s'])
    return stdout.trim()
  } catch (error) {
    throw new Error(`Cannot read the latest GenshinData commit: ${error instanceof Error ? error.message : error}`)
  }
})()

const version = commitSubject.match(/(?:Win|REL)(\d+\.\d+\.\d+)/i)?.[1]
if (!version) throw new Error(`No game version found in GenshinData commit subject: ${commitSubject}`)

try {
  await stat(downloader)
} catch {
  throw new Error('HoyoDown is not built; run npm run build first')
}

console.log(`GenshinData commit: ${commitSubject}`)
console.log(`Downloading Genshin ${version} voice packages into ${outputPath}`)

for (const name of packages) {
  console.log(`\n--- ${name} ---`)
  await run(downloader, [
    'game', 'hk4e', version, name, outputPath,
    '--yes',
    ...(dryRun ? ['--dry-run'] : [])
  ])
}

console.log(dryRun ? '\nThe requested voice packages are available.' : '\nThe requested voice packages are ready.')
