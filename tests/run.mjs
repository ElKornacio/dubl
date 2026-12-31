import { execFileSync } from 'node:child_process'
function run(name, ...args) {
  execFileSync(process.execPath, ['tests/' + name + '.mjs', ...args], {
    stdio: 'inherit',
  })
}
for (const test of [
  'energy',
  'transport',
  'capture',
  'ring',
  'show',
  'consensus',
  'confirmation',
  'media',
  'fixtures',
])
  run(test)
for (const format of ['m4a', 'mp3', 'wav', 'flac']) run('test', 'dub.' + format)
for (const test of ['variable', 'decoder', 'recovery']) run(test)
