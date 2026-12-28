import test from 'node:test';
import assert from 'node:assert/strict';
import { DIGITS, timePose, timeDigits, PARK, COLS } from '../src/digits.js';

// The typography drawn out, one glyph per clock: its two hands, written independently of the table in src.
const GLYPH = {
  '┌': [90, 180], '┐': [180, 270], '└': [0, 90], '┘': [0, 270], '│': [0, 180],
  '>': [90, 90], '<': [270, 270], 'v': [180, 180], '^': [0, 0], '.': [PARK, PARK],
};
const FONT = [
  ['┌┐', '││', '└┘'], ['.v', '.│', '.^'], ['>┐', '┌┘', '└<'], ['>┐', '>┘', '>┘'], ['vv', '└│', '.^'],
  ['┌<', '└┐', '>┘'], ['┌<', '│┐', '└┘'], ['>┐', '.│', '.^'], ['┌┐', '└┘', '└┘'], ['┌┐', '└│', '>┘'],
];
const pair = p => [...p].sort((a, b) => a - b);

test('every digit has the right hands', () => {
  for (let d = 0; d < 10; d++)
    for (let r = 0; r < 3; r++)
      for (let c = 0; c < 2; c++)
        assert.deepEqual(pair(DIGITS[d][r][c]), GLYPH[[...FONT[d][r]][c]], `digit ${d} row ${r} col ${c}`);
  assert.equal(new Set(DIGITS.map(d => JSON.stringify(d.map(r => r.map(pair))))).size, 10);
});

test('all 1440 minutes map to the right digits in both formats', () => {
  for (const format of [24, 12])
    for (let h = 0; h < 24; h++)
      for (let m = 0; m < 60; m++) {
        const hh = format === 24 ? h : [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11][h % 12];
        const want = [...String(hh).padStart(2, '0'), ...String(m).padStart(2, '0')].map(Number);
        assert.deepEqual(timeDigits(h, m, format), want);
        const pose = timePose(h, m, format);
        assert.equal(pose.length, 24);
        for (let k = 0; k < 4; k++)
          for (let r = 0; r < 3; r++)
            for (let c = 0; c < 2; c++)
              assert.deepEqual(pair(pose[r * COLS + 2 * k + c]), GLYPH[[...FONT[want[k]][r]][c]]);
      }
});
