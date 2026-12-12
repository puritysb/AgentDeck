// Type surface of generate-terrarium-rules.mjs for the vitest sync test.
import type { TerrariumRules, NATIVE_AQUARIUM_LAYOUT } from '../shared/src/terrarium-rules.js';

type NativeRules = TerrariumRules & typeof NATIVE_AQUARIUM_LAYOUT;

export declare function emitSwift(rules: NativeRules): string;
export declare function emitKotlin(rules: NativeRules): string;
export declare function emitCpp(rules: NativeRules): string;
export declare const OUTPUTS: ReadonlyArray<
  readonly [string, (rules: NativeRules) => string]
>;
