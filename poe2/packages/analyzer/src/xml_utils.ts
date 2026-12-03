// SPDX-License-Identifier: GPL-3.0-only
const INT_TOKEN_RE = /\d+/g;
const ATTR_RE = /([A-Za-z_][A-Za-z0-9_:-]*)\s*=\s*"([^"]*)"/g;

export interface ParsedXmlTreeSpec {
  readonly level: number | null;
  readonly treeVersion: string | null;
  readonly nodes: ReadonlySet<number>;
  readonly ws1: ReadonlySet<number>;
  readonly ws2: ReadonlySet<number>;
}

export function parseIntCsvSet(raw: string | undefined): Set<number> {
  const out = new Set<number>();
  if (!raw) {
    return out;
  }
  for (const m of raw.matchAll(INT_TOKEN_RE)) {
    const val = Number.parseInt(m[0], 10);
    if (Number.isFinite(val)) {
      out.add(val);
    }
  }
  return out;
}

export function parseXmlAttributes(openTagHeader: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of openTagHeader.matchAll(ATTR_RE)) {
    const key = m[1];
    const val = m[2];
    if (key !== undefined && val !== undefined) {
      attrs[key] = val;
    }
  }
  return attrs;
}

interface TagBlock {
  readonly full: string;
  readonly header: string;
  readonly inner: string;
  readonly start: number;
  readonly end: number;
  readonly selfClosing: boolean;
}

export function findXmlTagBlocks(xml: string, tagName: string): TagBlock[] {
  const out: TagBlock[] = [];
  const openRe = new RegExp(`<${tagName}\\b([^>]*?)(\\/?)>`, "g");
  let pos = 0;

  while (pos < xml.length) {
    openRe.lastIndex = pos;
    const m = openRe.exec(xml);
    if (m === null) {
      break;
    }
    const start = m.index;
    const header = m[1] ?? "";
    const selfClosing = m[2] === "/";
    const openEnd = openRe.lastIndex;

    if (selfClosing) {
      out.push({
        full: xml.slice(start, openEnd),
        header,
        inner: "",
        start,
        end: openEnd,
        selfClosing: true,
      });
      pos = openEnd;
      continue;
    }

    const nestedRe = new RegExp(`<(\\/?)${tagName}\\b[^>]*?(\\/?)>`, "g");
    nestedRe.lastIndex = openEnd;
    let depth = 1;
    let closeStart = -1;
    let closeEnd = -1;

    while (depth > 0) {
      const nm = nestedRe.exec(xml);
      if (nm === null) {
        break;
      }
      const isClose = nm[1] === "/";
      const isSelf = nm[2] === "/";
      if (isClose) {
        depth -= 1;
        if (depth === 0) {
          closeStart = nm.index;
          closeEnd = nestedRe.lastIndex;
          break;
        }
      } else if (!isSelf) {
        depth += 1;
      }
    }

    if (closeEnd < 0) {
      break;
    }
    out.push({
      full: xml.slice(start, closeEnd),
      header,
      inner: xml.slice(openEnd, closeStart),
      start,
      end: closeEnd,
      selfClosing: false,
    });
    pos = closeEnd;
  }

  return out;
}

export function findFirstXmlTag(xml: string, tagName: string): TagBlock | null {
  return findXmlTagBlocks(xml, tagName)[0] ?? null;
}

export function parseActiveTreeSpecFromXml(xmlText: string): ParsedXmlTreeSpec {
  const empty: ParsedXmlTreeSpec = {
    level: null,
    treeVersion: null,
    nodes: new Set(),
    ws1: new Set(),
    ws2: new Set(),
  };
  if (!xmlText?.trimStart().startsWith("<")) {
    return empty;
  }

  let level: number | null = null;
  const buildBlock = findFirstXmlTag(xmlText, "Build");
  if (buildBlock !== null) {
    const rawLv = (parseXmlAttributes(buildBlock.header).level ?? "").trim();
    if (/^\d+$/.test(rawLv)) {
      level = Number.parseInt(rawLv, 10);
    }
  }

  const treeBlock = findFirstXmlTag(xmlText, "Tree");
  if (treeBlock === null) {
    return { ...empty, level };
  }
  const specs = findXmlTagBlocks(treeBlock.inner, "Spec");
  if (specs.length === 0) {
    return { ...empty, level };
  }

  const rawActive = (parseXmlAttributes(treeBlock.header).activeSpec ?? "1").trim();
  const activeIdx = /^\d+$/.test(rawActive) ? Number.parseInt(rawActive, 10) : 1;
  const chosen = activeIdx >= 1 && activeIdx <= specs.length ? specs[activeIdx - 1] : specs[0];
  if (chosen === undefined) {
    return { ...empty, level };
  }

  const specAttrs = parseXmlAttributes(chosen.header);
  const treeVersion = (specAttrs.treeVersion ?? "").trim() || null;
  const ws1Block = findFirstXmlTag(chosen.inner, "WeaponSet1");
  const ws2Block = findFirstXmlTag(chosen.inner, "WeaponSet2");
  const ws1 = parseIntCsvSet(
    ws1Block !== null ? parseXmlAttributes(ws1Block.header).nodes : undefined,
  );
  const ws2 = parseIntCsvSet(
    ws2Block !== null ? parseXmlAttributes(ws2Block.header).nodes : undefined,
  );
  const baseNodes = parseIntCsvSet(specAttrs.nodes);

  const allNodes = new Set<number>(baseNodes);
  for (const n of ws1) allNodes.add(n);
  for (const n of ws2) allNodes.add(n);

  return { level, treeVersion, nodes: allNodes, ws1, ws2 };
}

function replaceXmlSection(mainXml: string, refXml: string, tagName: string): string {
  const refBlock = findFirstXmlTag(refXml, tagName);
  if (refBlock === null) {
    return mainXml;
  }
  const mainBlock = findFirstXmlTag(mainXml, tagName);
  if (mainBlock !== null) {
    return `${mainXml.slice(0, mainBlock.start)}${refBlock.full}${mainXml.slice(mainBlock.end)}`;
  }
  const rootCloseIdx = mainXml.lastIndexOf("</PathOfBuilding2>");
  if (rootCloseIdx >= 0) {
    return `${mainXml.slice(0, rootCloseIdx)}${refBlock.full}${mainXml.slice(rootCloseIdx)}`;
  }
  return mainXml;
}

function setTagAttribute(openTag: string, attrName: string, attrValue: string): string {
  const re = new RegExp(`(\\b${attrName}\\s*=\\s*)"[^"]*"`);
  if (re.test(openTag)) {
    return openTag.replace(re, `$1"${attrValue}"`);
  }
  const closePos = openTag.endsWith("/>") ? openTag.length - 2 : openTag.length - 1;
  return `${openTag.slice(0, closePos)} ${attrName}="${attrValue}"${openTag.slice(closePos)}`;
}

function isSupportGemTag(header: string, index: number): boolean {
  const attrs = parseXmlAttributes(header);
  const nameSpec = (attrs.nameSpec ?? "").toLowerCase();
  const skillId = (attrs.skillId ?? "").toLowerCase();
  const gemId = (attrs.gemId ?? "").toLowerCase();
  if (nameSpec.includes("support") || skillId.includes("support") || gemId.includes("support")) {
    return true;
  }
  return index > 0;
}

function locateMainSkillBlock(xml: string): {
  readonly block: TagBlock;
  readonly offsetInRoot: number;
} | null {
  const buildBlock = findFirstXmlTag(xml, "Build");
  const rawMain =
    buildBlock !== null ? (parseXmlAttributes(buildBlock.header).mainSocketGroup ?? "1") : "1";
  const mainIdx = /^\d+$/.test(rawMain) ? Number.parseInt(rawMain, 10) : 1;

  const skillsBlock = findFirstXmlTag(xml, "Skills");
  if (skillsBlock === null) {
    return null;
  }
  const skillsOpenLen = skillsBlock.full.indexOf(">") + 1;
  const skillsInnerStart = skillsBlock.start + skillsOpenLen;

  const activeSetId = parseXmlAttributes(skillsBlock.header).activeSkillSet ?? "1";
  const skillSets = findXmlTagBlocks(skillsBlock.inner, "SkillSet");
  const chosenSet =
    skillSets.find((s) => parseXmlAttributes(s.header).id === activeSetId) ?? skillSets[0];

  const containerXml = chosenSet !== undefined ? chosenSet.inner : skillsBlock.inner;
  const containerOffset =
    chosenSet !== undefined
      ? skillsInnerStart + chosenSet.start + chosenSet.full.indexOf(">") + 1
      : skillsInnerStart;

  const groups = findXmlTagBlocks(containerXml, "Skill");
  if (groups.length === 0) {
    return null;
  }
  const idx = Math.max(0, Math.min(mainIdx - 1, groups.length - 1));
  const target = groups[idx];
  return target !== undefined ? { block: target, offsetInRoot: containerOffset } : null;
}

export type CompareDimensionKey = "items" | "tree" | "main_skill" | "supports" | "config";

export function spliceDimensionXml(
  mainXml: string,
  refXml: string,
  dimension: CompareDimensionKey,
): string {
  if (dimension === "items") {
    return replaceXmlSection(mainXml, refXml, "Items");
  }
  if (dimension === "config") {
    return replaceXmlSection(mainXml, refXml, "Config");
  }
  if (dimension === "tree") {
    let out = replaceXmlSection(mainXml, refXml, "Tree");
    const mBuild = findFirstXmlTag(out, "Build");
    const rBuild = findFirstXmlTag(refXml, "Build");
    if (mBuild !== null && rBuild !== null) {
      const rAttrs = parseXmlAttributes(rBuild.header);
      const openEnd = mBuild.full.indexOf(">") + 1;
      let newOpen = mBuild.full.slice(0, openEnd);
      for (const attr of ["className", "ascendClassName", "level"] as const) {
        const val = rAttrs[attr];
        if (val !== undefined && val.length > 0) {
          newOpen = setTagAttribute(newOpen, attr, val);
        }
      }
      const rebuilt = `${newOpen}${mBuild.full.slice(openEnd)}`;
      out = `${out.slice(0, mBuild.start)}${rebuilt}${out.slice(mBuild.end)}`;
    }
    return out;
  }

  const mLoc = locateMainSkillBlock(mainXml);
  const rLoc = locateMainSkillBlock(refXml);
  if (mLoc === null || rLoc === null) {
    return mainXml;
  }
  const mGems = findXmlTagBlocks(mLoc.block.inner, "Gem");
  const rGems = findXmlTagBlocks(rLoc.block.inner, "Gem");
  const mActive = mGems.filter((g, i) => !isSupportGemTag(g.header, i));
  const mSupps = mGems.filter((g, i) => isSupportGemTag(g.header, i));
  const rActive = rGems.filter((g, i) => !isSupportGemTag(g.header, i));
  const rSupps = rGems.filter((g, i) => isSupportGemTag(g.header, i));

  const newGems =
    dimension === "main_skill"
      ? [...(rActive.length > 0 ? rActive : mActive), ...mSupps]
      : [...mActive, ...rSupps];

  const openEnd = mLoc.block.full.indexOf(">") + 1;
  let newOpen = mLoc.block.full.slice(0, openEnd);
  if (dimension === "main_skill") {
    const rMainActive = parseXmlAttributes(rLoc.block.header).mainActiveSkill;
    if (rMainActive !== undefined && rMainActive.length > 0) {
      newOpen = setTagAttribute(newOpen, "mainActiveSkill", rMainActive);
    }
  }
  const newSkillXml = `${newOpen}\n${newGems.map((g) => g.full).join("\n")}\n</Skill>`;
  const absStart = mLoc.offsetInRoot + mLoc.block.start;
  const absEnd = mLoc.offsetInRoot + mLoc.block.end;
  return `${mainXml.slice(0, absStart)}${newSkillXml}${mainXml.slice(absEnd)}`;
}
