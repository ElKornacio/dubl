import { captions, at, clock, parseFile } from '../web/media.js'
import assert from 'node:assert/strict'
const c = captions(
  'WEBVTT\n\n00:03.500 --> 00:07.000\n<i>Иван</i>\n\n00:00:04,500 --> 00:00:05,900\nБ.\nА.\n',
)
assert.equal(at(c, 3.49), '')
assert.equal(at(c, 3.5), 'Иван')
assert.equal(at(c, 4.5), 'Иван\nБ.\nА.')
assert.equal(at(c, 5.9), 'Иван')
assert.equal(at(c, 7), '')
assert.equal(at(c, 4), 'Иван')
assert.equal(clock(9000), '02:30:00')
const times = '1\r\n00:00:05,000 --> 00:02:09,030\r\n'
const cp = new Blob([times, new Uint8Array([207, 240, 232, 226, 229, 242])])
assert.equal(at(await parseFile(cp), 7), 'Привет')
assert.equal(
  at(
    await parseFile(
      new Blob([Buffer.from('\ufeff' + times + 'Мир', 'utf16le')]),
    ),
    7,
  ),
  'Мир',
)
assert.throws(() => captions('<script>'))
console.log('Subtitles PASS')
