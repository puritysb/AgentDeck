#!/usr/bin/env node
// Generate Swift/Kotlin/C++ mirrors of the terrarium rules SSOT
// (shared/src/terrarium-rules.ts).
//
//   pnpm generate-terrarium-rules            regenerate the three mirrors
//   pnpm generate-terrarium-rules --check    exit 1 if any mirror drifted
//
// Requires shared to be built first (`pnpm --filter @agentdeck/shared build`
// or `pnpm build`) — the CLI imports the rules from shared/dist. The vitest
// sync test imports the emitters below directly with the TS source, so drift
// is caught in CI even if this CLI is never run.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const HEADER =
  'GENERATED FILE — DO NOT EDIT.\n' +
  'Source of truth: shared/src/terrarium-rules.ts\n' +
  'Regenerate: pnpm generate-terrarium-rules (drift gated by shared/src/__tests__/terrarium-rules.test.ts)';

function comment(prefix) {
  return HEADER.split('\n').map((l) => `${prefix} ${l}`).join('\n');
}

// Emit a float literal that survives Float/constexpr parsing in all three
// languages (JS prints 0.78 as "0.78", integers get a trailing ".0").
function f(value) {
  const s = String(value);
  return s.includes('.') ? s : `${s}.0`;
}

// Emit the same discrete mappings for both color dashboards. Neither table
// belongs to the baked matrix bundle or the firmware's weather cue policy.
function atmosphere(rules, swift) {
  const a = rules.atmosphere;
  const rows = Object.entries(a.conditions).flatMap(([name, codes]) =>
    codes.map(code => swift ? `${code}: "${name}"` : `${code} to "${name}"`));
  return Object.entries(a).map(([key, value]) => {
    const name = 'sky' + key[0].toUpperCase() + key.slice(1);
    const isArray = Array.isArray(value);
    const map = key === 'conditions';
    const strings = isArray && typeof value[0] === 'string';
    if (swift) {
      const type = map ? '[Int: String]' : isArray ? (strings ? '[String]' : '[Double]') : null;
      return `    static let ${name}${type ? ': ' + type : ''} = ${map ? '[' + rows.join(', ') + ']' : JSON.stringify(value)}`;
    }
    const constant = name.replace(/[A-Z]/g, c => '_' + c).toUpperCase();
    const lunar = key.startsWith('lunar');
    const expr = map ? `mapOf(${rows.join(', ')})` : isArray
      ? strings ? `listOf(${value.map(v => JSON.stringify(v)).join(', ')})`
        : lunar ? `doubleArrayOf(${value.map(f).join(', ')})`
        : `floatArrayOf(${value.map(v => f(v) + 'f').join(', ')})`
      : JSON.stringify(value) + (key.endsWith('Ms') ? 'L' : typeof value === 'number' && !Number.isInteger(value) ? 'f' : '');
    return `    ${map || isArray ? '' : 'const '}val ${constant} = ${expr}`;
  }).join('\n');
}

export function emitSwift(rules) {
  const c = rules.crayfish;
  return `${comment('//')}

/// Cross-platform terrarium rules. See shared/src/terrarium-rules.ts for
/// what each value means and the clearance invariant they encode.
enum TerrariumRules {
${atmosphere(rules, true)}
    static let pixooUsageRowHeight: Int = ${rules.pixooUsageRowHeight}
    static let pixooUsageCreatureMargin: Int = ${rules.pixooUsageCreatureMargin}
    static let hermesShellClosed: [String] = ${JSON.stringify(rules.hermesShellPixels.closed)}
    static let hermesShellOpen: [String] = ${JSON.stringify(rules.hermesShellPixels.open)}
    static let pixelShortEdge = ${rules.pixelHabitat.shortEdgeCells}
    static let pixelDepthBands = ${rules.pixelHabitat.depthBands}
    static let pixelColumnCells = ${rules.pixelHabitat.columnCells}
    static let pixelRimOpacity = ${rules.pixelHabitat.rimOpacity}
    static let pixelReef = ${JSON.stringify(rules.pixelHabitat.reef)}
    static let nativeResidentLimit: Int = ${rules.nativeResidentLimit}
${Object.entries(rules.ciCompanion).map(([key, value]) => `    static let ciCompanion${key[0].toUpperCase() + key.slice(1)}: ${key.startsWith('seed') ? 'UInt32' : 'Float'} = ${key.startsWith('seed') ? value : f(value)}`).join('\n')}
${Object.entries(rules.hermesHome).map(([key, value]) => `    static let hermesHome${key[0].toUpperCase() + key.slice(1)}: Float = ${f(value)}`).join('\n')}
${Object.entries(rules.personalHabitat).map(([key, value]) => `    static let personalHabitat${key[0].toUpperCase() + key.slice(1)}: Float = ${f(value)}`).join('\n')}
${Object.entries(rules.nativeActivity).map(([key, value]) => `    static let nativeActivity${key[0].toUpperCase() + key.slice(1)}: Float = ${f(value)}`).join('\n')}
    static let nativeLabelDenseResidentCount: Int = ${rules.nativeLabel.denseResidentCount}
${Object.entries(rules.nativeLabel).filter(([key]) => key !== 'denseResidentCount').map(([key, value]) => `    static let nativeLabel${key[0].toUpperCase() + key.slice(1)}: Float = ${f(value)}`).join('\n')}
    static let nativeCameraFov: Float = ${f(rules.nativeCameraFov)}
    static let nativeCameraWideFov: Float = ${f(rules.nativeCameraWideFov)}
    static let nativeViewingDistance: Float = ${f(rules.nativeViewingDistance)}
    static let nativeCameraTargetY: Float = ${f(rules.nativeCameraTargetY)}
    static let nativeCameraRise: Float = ${f(rules.nativeCameraRise)}
    static let nativeOpenClawScale: Float = ${f(rules.nativeOpenClawScale)}
    static let nativeFloorMinWidth: Float = ${f(rules.nativeFloorMinWidth)}
    static let nativeFloorMaxWidth: Float = ${f(rules.nativeFloorMaxWidth)}
    static let nativeFloorWidthPerAspect: Float = ${f(rules.nativeFloorWidthPerAspect)}
    static let nativeFloorColumnArea: Float = ${f(rules.nativeFloorColumnArea)}
    static let nativeFloorCellScale: Float = ${f(rules.nativeFloorCellScale)}
    static let nativeFloorCrowdScale: Float = ${f(rules.nativeFloorCrowdScale)}
    static let residentFloorMargin: Float = ${f(rules.residentFloorMargin)}
    static let nativeViewingResponseSeconds: Float = ${f(rules.nativeViewingResponseSeconds)}
    static let nativeWaterTint: Float = ${f(rules.nativeWaterTint)}
    static let nativeDepthFadeStart: Float = ${f(rules.nativeDepthFadeStart)}
    static let nativeDepthFadeShoulder: Float = ${f(rules.nativeDepthFadeShoulder)}
    static let nativeDepthFadeShoulderOpacity: Float = ${f(rules.nativeDepthFadeShoulderOpacity)}
    static let nativeDepthFadeEndOpacity: Float = ${f(rules.nativeDepthFadeEndOpacity)}
    static let nativeCameraWideAspect: Float = ${f(rules.nativeCameraWideAspect)}
    static let crayfishHomeX: Float = ${f(c.homeX)}
    static let crayfishSittingY: Float = ${f(c.sittingY)}
    static let crayfishWidthFraction: Float = ${f(c.widthFrac)}
    static let crayfishClearMaxX: Float = ${f(c.clearMaxX)}
    static let floorRestYMin: Float = ${f(rules.floorRestStrip.yMin)}
    static let floorSpacingMinX: Float = ${f(rules.floorSpacing.minX)}
    static let floorSpacingMinGapRatio: Float = ${f(rules.floorSpacing.minGapRatio)}
    static let floorRestYMax: Float = ${f(rules.floorRestStrip.yMax)}
    static let antigravityHoverYMin: Float = ${f(rules.antigravityHoverStrip.yMin)}
    static let antigravityHoverYMax: Float = ${f(rules.antigravityHoverStrip.yMax)}
    static let resterMaxWidthFraction: Float = ${f(rules.resterMaxWidthFrac)}
}
`;
}

export function emitKotlin(rules) {
  const c = rules.crayfish;
  return `${comment('//')}
package dev.agentdeck.terrarium

/**
 * Cross-platform terrarium rules. See shared/src/terrarium-rules.ts for
 * what each value means and the clearance invariant they encode.
 */
object TerrariumRules {
${atmosphere(rules, false)}
    const val PIXEL_SHORT_EDGE = ${rules.pixelHabitat.shortEdgeCells}
    const val PIXEL_DEPTH_BANDS = ${rules.pixelHabitat.depthBands}
    const val PIXEL_COLUMN_CELLS = ${rules.pixelHabitat.columnCells}
    const val PIXEL_RIM_OPACITY = ${f(rules.pixelHabitat.rimOpacity)}f
    val PIXEL_REEF = listOf(${rules.pixelHabitat.reef.join(', ')})
    const val NATIVE_RESIDENT_LIMIT = ${rules.nativeResidentLimit}
${Object.entries(rules.ciCompanion).map(([key, value]) => `    const val CI_COMPANION_${key.replace(/[A-Z]/g, m => '_' + m).toUpperCase()} = ${key.startsWith('seed') ? value + 'L' : f(value) + 'f'}`).join('\n')}
${Object.entries(rules.hermesHome).map(([key, value]) => `    const val HERMES_HOME_${key.replace(/[A-Z]/g, c => '_' + c).toUpperCase()} = ${f(value)}f`).join('\n')}
${Object.entries(rules.personalHabitat).map(([key, value]) => `    const val PERSONAL_HABITAT_${key.replace(/[A-Z]/g, c => '_' + c).toUpperCase()} = ${f(value)}f`).join('\n')}
${Object.entries(rules.nativeActivity).map(([key, value]) => `    const val NATIVE_ACTIVITY_${key.replace(/[A-Z]/g, c => '_' + c).toUpperCase()} = ${f(value)}f`).join('\n')}
    const val NATIVE_LABEL_DENSE_RESIDENT_COUNT = ${rules.nativeLabel.denseResidentCount}
${Object.entries(rules.nativeLabel).filter(([key]) => key !== 'denseResidentCount').map(([key, value]) => `    const val NATIVE_LABEL_${key.replace(/[A-Z]/g, c => '_' + c).toUpperCase()} = ${f(value)}f`).join('\n')}
    const val NATIVE_CAMERA_FOV = ${f(rules.nativeCameraFov)}f
    const val NATIVE_CAMERA_WIDE_FOV = ${f(rules.nativeCameraWideFov)}f
    const val NATIVE_VIEWING_DISTANCE = ${f(rules.nativeViewingDistance)}f
    const val NATIVE_CAMERA_TARGET_Y = ${f(rules.nativeCameraTargetY)}f
    const val NATIVE_CAMERA_RISE = ${f(rules.nativeCameraRise)}f
    const val NATIVE_OPEN_CLAW_SCALE = ${f(rules.nativeOpenClawScale)}f
    const val NATIVE_FLOOR_MIN_WIDTH = ${f(rules.nativeFloorMinWidth)}f
    const val NATIVE_FLOOR_MAX_WIDTH = ${f(rules.nativeFloorMaxWidth)}f
    const val NATIVE_FLOOR_WIDTH_PER_ASPECT = ${f(rules.nativeFloorWidthPerAspect)}f
    const val NATIVE_FLOOR_COLUMN_AREA = ${f(rules.nativeFloorColumnArea)}f
    const val NATIVE_FLOOR_CELL_SCALE = ${f(rules.nativeFloorCellScale)}f
    const val NATIVE_FLOOR_CROWD_SCALE = ${f(rules.nativeFloorCrowdScale)}f
    const val RESIDENT_FLOOR_MARGIN = ${f(rules.residentFloorMargin)}f
    const val NATIVE_VIEWING_RESPONSE_SECONDS = ${f(rules.nativeViewingResponseSeconds)}f
    const val NATIVE_WATER_TINT = ${f(rules.nativeWaterTint)}f
    const val NATIVE_DEPTH_FADE_START = ${f(rules.nativeDepthFadeStart)}f
    const val NATIVE_DEPTH_FADE_SHOULDER = ${f(rules.nativeDepthFadeShoulder)}f
    const val NATIVE_DEPTH_FADE_SHOULDER_OPACITY = ${f(rules.nativeDepthFadeShoulderOpacity)}f
    const val NATIVE_DEPTH_FADE_END_OPACITY = ${f(rules.nativeDepthFadeEndOpacity)}f
    const val NATIVE_CAMERA_WIDE_ASPECT = ${f(rules.nativeCameraWideAspect)}f
    const val CRAYFISH_HOME_X = ${f(c.homeX)}f
    const val CRAYFISH_SITTING_Y = ${f(c.sittingY)}f
    const val CRAYFISH_WIDTH_FRACTION = ${f(c.widthFrac)}f
    const val CRAYFISH_CLEAR_MAX_X = ${f(c.clearMaxX)}f
    const val FLOOR_REST_Y_MIN = ${f(rules.floorRestStrip.yMin)}f
    const val FLOOR_SPACING_MIN_X = ${f(rules.floorSpacing.minX)}f
    const val FLOOR_SPACING_MIN_GAP_RATIO = ${f(rules.floorSpacing.minGapRatio)}f
    const val FLOOR_REST_Y_MAX = ${f(rules.floorRestStrip.yMax)}f
    const val ANTIGRAVITY_HOVER_Y_MIN = ${f(rules.antigravityHoverStrip.yMin)}f
    const val ANTIGRAVITY_HOVER_Y_MAX = ${f(rules.antigravityHoverStrip.yMax)}f
    const val RESTER_MAX_WIDTH_FRACTION = ${f(rules.resterMaxWidthFrac)}f
}
`;
}

export function emitCpp(rules) {
  const c = rules.crayfish;
  return `${comment('//')}
#pragma once
#include <stdint.h>

// Cross-platform terrarium rules. See shared/src/terrarium-rules.ts for
// what each value means and the clearance invariant they encode.
// C++11-safe (util/-grade): plain constexpr values; standard integer types only.
namespace TerrariumRules {
constexpr uint32_t SkyLeaseMs = ${rules.atmosphere.leaseMs}u;
${['phases','seasonNames','weatherNames','phaseInk','seasonInk','weatherInk'].map(key => {
  const ink = key.endsWith('Ink');
  const values = rules.atmosphere[key].map(v => ink ? '0x' + v : JSON.stringify(v));
  return `constexpr ${ink ? 'uint32_t' : 'const char*'} Sky${key[0].toUpperCase() + key.slice(1)}[] = { ${values.join(', ')} };`;
}).join('\n')}
${Object.entries(rules.ciCompanion).map(([key, value]) => `constexpr ${key.startsWith('seed') ? 'uint32_t' : 'float'} CiCompanion${key[0].toUpperCase() + key.slice(1)} = ${key.startsWith('seed') ? value + 'u' : f(value) + 'f'};`).join('\n')}
${Object.entries(rules.hermesHome).map(([key, value]) => `constexpr float HermesHome${key[0].toUpperCase() + key.slice(1)} = ${f(value)}f;`).join('\n')}
constexpr float CrayfishHomeX = ${f(c.homeX)}f;
constexpr float CrayfishSittingY = ${f(c.sittingY)}f;
constexpr float CrayfishWidthFraction = ${f(c.widthFrac)}f;
constexpr float CrayfishClearMaxX = ${f(c.clearMaxX)}f;
constexpr float FloorRestYMin = ${f(rules.floorRestStrip.yMin)}f;
constexpr float FloorRestYMax = ${f(rules.floorRestStrip.yMax)}f;
constexpr float AntigravityHoverYMin = ${f(rules.antigravityHoverStrip.yMin)}f;
constexpr float AntigravityHoverYMax = ${f(rules.antigravityHoverStrip.yMax)}f;
constexpr float ResterMaxWidthFraction = ${f(rules.resterMaxWidthFrac)}f;
// Name tags (DESIGN.md §6.4): at or above this many residents idle tags collapse.
constexpr int NativeLabelDenseResidentCount = ${rules.nativeLabel.denseResidentCount};
}  // namespace TerrariumRules
`;
}

export const OUTPUTS = [
  ['apple/AgentDeck/Terrarium/TerrariumRules.generated.swift', emitSwift],
  ['android/app/src/main/kotlin/dev/agentdeck/terrarium/TerrariumRules.generated.kt', emitKotlin],
  ['esp32/src/ui/terrarium/terrarium_rules_generated.h', emitCpp],
];

async function main() {
  let rules;
  try {
    const { TERRARIUM_RULES, NATIVE_AQUARIUM_LAYOUT } = await import('../shared/dist/terrarium-rules.js');
    rules = { ...TERRARIUM_RULES, ...NATIVE_AQUARIUM_LAYOUT };
  } catch {
    console.error('shared/dist not found — run `pnpm --filter @agentdeck/shared build` first');
    process.exit(1);
  }
  const check = process.argv.includes('--check');
  let drifted = false;
  for (const [rel, emit] of OUTPUTS) {
    const abs = path.join(projectDir, rel);
    const next = emit(rules);
    const prev = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
    if (check) {
      if (prev !== next) {
        console.error(`DRIFT: ${rel}`);
        drifted = true;
      }
    } else if (prev !== next) {
      fs.writeFileSync(abs, next);
      console.log(`wrote ${rel}`);
    } else {
      console.log(`up-to-date ${rel}`);
    }
  }
  if (check) {
    console.log(drifted ? 'terrarium rules mirrors DRIFTED' : 'terrarium rules mirrors in sync');
    process.exit(drifted ? 1 : 0);
  }
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) await main();
