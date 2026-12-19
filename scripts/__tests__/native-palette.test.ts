import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { countRendererColours, measure, readBaseline, regressions } from '../check-native-palette.mjs';

describe('native and renderer palette ratchet', () => {
  it('adds no raw colour literal to a monitored file', () => {
    // Use a design token (DesignTokens.* / ProductPalette::*), or remove a literal
    // and run `node scripts/check-native-palette.mjs --write` to lower the floor.
    expect(regressions(measure(), readBaseline())).toEqual([]);
  });

  it('counts literal colours after SVG URLs and interpolations while ignoring comments', () => {
    const source = [
      '// const example = "#123";',
      'const svg = \'<svg xmlns="http://www.w3.org/2000/svg"><rect fill="#000"/></svg>\';',
      'const path = `<path d="${d}" stroke="#abcdef" fill="${active ? "#ffff" : token}"/>`;',
      '/* "#123456" */ const accent = "#11223344";',
    ].join('\n');
    expect(countRendererColours(source)).toBe(4);
  });

  it('flags a file that gains a literal and a new file that starts with one', () => {
    expect(regressions({ 'a.swift': 3, 'b.kt': 1 }, { 'a.swift': 2 })).toEqual([
      { file: 'a.swift', baseline: 2, current: 3 },
      { file: 'b.kt', baseline: 0, current: 1 },
    ]);
    expect(regressions({ 'a.swift': 1 }, { 'a.swift': 2 })).toEqual([]);
  });
});

it('reserves hardware black for the camera housing in the Mac app', () => {
  const files = execFileSync('git', ['ls-files', '-z', 'apple/AgentDeck/*.swift'], { encoding: 'utf8' })
    .split('\0').filter(Boolean);
  const consumers = files.filter((file) => /\.hardwareBlack\b/.test(readFileSync(file, 'utf8')));
  expect(consumers).toEqual(['apple/AgentDeck/UI/MenuBar/NotchIslandView.swift']);
});
