// SPDX-License-Identifier: GPL-3.0-only
/**
 * CN/TW local stat prefix normalization for craft matching. Character
 * folding itself is core's `foldHan`.
 */
import { foldHan } from "@pob4agents/core";

/**
 * #34-B2: Tencent CN & TW local item modifier prefixes (stored in folded Simplified form).
 * After `foldHan`, `該裝備的` -> `该装备的`, `此裝備的` -> `此装备的`, `該物品的` -> `该物品的`, etc.
 */
export const ZH_LOCAL_STAT_PREFIXES: readonly string[] = [
  "该装备的",
  "此物品的",
  "此装备的",
  "该物品的",
  "本装备的",
  "本物品的",
  "该武器的",
  "此武器的",
] as const;

const ZH_EQUIP_ATTACH_PREFIXES: readonly string[] = [
  "此物品附加",
  "此装备附加",
  "该物品附加",
  "本装备附加",
] as const;

/**
 * Generate normalized fallback variants of a Chinese stat line for `#34-B2` local prefix handling.
 * Callers MUST try the raw line FIRST (so exact local templates like `该装备的能量护盾提高 #%`
 * keep matching local ES rather than collapsing to global maximum ES).
 */
export function expandZhLocalStatVariants(rawLine: string): readonly string[] {
  const trimmed = rawLine.trim();
  const folded = foldHan(trimmed);
  const variants: string[] = [];
  const seen = new Set<string>([folded]);

  for (const pref of ZH_LOCAL_STAT_PREFIXES) {
    if (folded.startsWith(pref)) {
      const stripped = folded.slice(pref.length).trim();
      if (stripped.length > 0 && !seen.has(stripped)) {
        seen.add(stripped);
        variants.push(stripped);
      }
    }
  }

  for (const pref of ZH_EQUIP_ATTACH_PREFIXES) {
    if (folded.startsWith(pref)) {
      const alt = `该装备附加${folded.slice(pref.length)}`;
      if (!seen.has(alt)) {
        seen.add(alt);
        variants.push(alt);
      }
    }
  }

  return variants;
}
