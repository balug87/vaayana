import { assert } from './validation';

/** A namespace-agnostic element tree: prefixes are dropped from element and attribute names. */
/** `parts` keeps text and child elements in document order, so mixed content reads in order. */
export interface XmlElement { name: string; attributes: Record<string, string>; children: XmlElement[]; text: string; parts: (string | XmlElement)[]; }

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}
const local = (name: string) => name.slice(name.indexOf(':') + 1);

/**
 * Small, forgiving XML reader for EPUB package files. It never resolves external entities or DTDs,
 * and limits depth and size, so a hostile file cannot make it fetch or expand anything.
 */
export function parseXml(source: string, maxLength = 4 * 1024 * 1024): XmlElement {
  assert(source.length <= maxLength, 'The XML document is too large.');
  const root: XmlElement = { name: '#document', attributes: {}, children: [], text: '', parts: [] };
  const stack: XmlElement[] = [root];
  const tag = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<![^>]*>|<\?[\s\S]*?\?>|<\/\s*([^\s>]+)\s*>|<\s*([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  let last = 0;
  for (let match = tag.exec(source); match; match = tag.exec(source)) {
    const current = stack.at(-1)!;
    const between = decodeEntities(source.slice(last, match.index));
    if (between) { current.text += between; current.parts.push(between); }
    last = tag.lastIndex;
    if (match[1] !== undefined) { current.text += match[1]; current.parts.push(match[1]); continue; }
    if (match[2]) {
      const name = local(match[2]);
      const index = stack.map((element) => element.name).lastIndexOf(name);
      if (index > 0) stack.length = index;
      continue;
    }
    if (!match[3]) continue;
    const attributes: Record<string, string> = {};
    for (const attribute of match[4].matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attributes[local(attribute[1])] = decodeEntities(attribute[2] ?? attribute[3] ?? '');
    const element: XmlElement = { name: local(match[3]), attributes, children: [], text: '', parts: [] };
    current.children.push(element); current.parts.push(element);
    if (!match[5]) { stack.push(element); assert(stack.length <= 64, 'The XML document is nested too deeply.'); }
  }
  return root;
}
export function* descendants(element: XmlElement): Generator<XmlElement> {
  for (const child of element.children) { yield child; yield* descendants(child); }
}
export const findAll = (element: XmlElement, name: string) => [...descendants(element)].filter((child) => child.name === name);
const rawText = (element: XmlElement): string => element.parts.map((part) => typeof part === 'string' ? part : rawText(part)).join('');
export const textOf = (element: XmlElement): string => rawText(element).trim();
