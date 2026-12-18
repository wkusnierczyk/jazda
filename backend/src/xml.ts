import { SaxesParser } from "saxes";

// A small element tree read from XML with saxes, a strict streaming parser in plain JavaScript
// (no DOM, no native code), so it runs in workerd and in Node.js alike. The tree keeps each
// element's local name (the namespace prefix dropped: OJP mixes its own default namespace with
// `siri:`, and another server may write `ojp:`), its children and its own text; attributes are
// not kept, as nothing read from OJP needs them. Subtrees named in `skip` are not built at all,
// which keeps track geometry and service notes out of memory. A DTD's entities are refused by
// saxes, so no entity expansion or external fetch can happen.

export interface XmlElement {
  readonly name: string;
  readonly children: XmlElement[];
  /** The element's own text, its children's left out, as written: not trimmed. */
  text: string;
}

export class XmlError extends Error {}

export interface ReadOptions {
  /** Local names whose whole subtree is dropped. */
  skip?: ReadonlySet<string>;
}

function localName(name: string): string {
  const colon = name.indexOf(":");
  return colon < 0 ? name : name.slice(colon + 1);
}

/** A parser that builds the tree as text is written to it. */
class TreeBuilder {
  private readonly parser = new SaxesParser({ position: false });
  private readonly stack: XmlElement[] = [];
  private root: XmlElement | null = null;
  /** The depth inside a skipped subtree; 0 when not in one. */
  private skipping = 0;

  constructor(skip: ReadonlySet<string>) {
    this.parser.on("opentag", (tag) => {
      if (this.skipping > 0) {
        if (!tag.isSelfClosing) this.skipping++;
        return;
      }
      const name = localName(tag.name);
      if (skip.has(name)) {
        if (!tag.isSelfClosing) this.skipping = 1;
        return;
      }
      const element: XmlElement = { name, children: [], text: "" };
      const parent = this.stack[this.stack.length - 1];
      if (parent) parent.children.push(element);
      else this.root = element;
      if (!tag.isSelfClosing) this.stack.push(element);
    });
    this.parser.on("closetag", (tag) => {
      if (tag.isSelfClosing) return;
      if (this.skipping > 0) {
        this.skipping--;
        return;
      }
      this.stack.pop();
    });
    const addText = (text: string): void => {
      const current = this.stack[this.stack.length - 1];
      if (current && this.skipping === 0) current.text += text;
    };
    this.parser.on("text", addText);
    this.parser.on("cdata", addText);
    this.parser.on("error", (thrown) => {
      throw new XmlError(thrown.message);
    });
  }

  write(chunk: string): void {
    this.parser.write(chunk);
  }

  close(): XmlElement {
    this.parser.close();
    if (!this.root) throw new XmlError("no root element");
    return this.root;
  }
}

/** The tree of a whole document. */
export function readXml(text: string, options: ReadOptions = {}): XmlElement {
  const builder = new TreeBuilder(options.skip ?? new Set());
  builder.write(text);
  return builder.close();
}

/**
 * The tree of a document read from a byte stream a chunk at a time, so that the text is never
 * held whole. More than `maxBytes` bytes, or bytes that are not UTF-8, is an `XmlError`.
 */
export async function readXmlStream(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  options: ReadOptions = {},
): Promise<XmlElement> {
  const builder = new TreeBuilder(options.skip ?? new Set());
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const reader = stream.getReader();
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new XmlError(`more than ${String(maxBytes)} bytes`);
      builder.write(decoder.decode(value, { stream: true }));
    }
    builder.write(decoder.decode());
  } catch (thrown) {
    await reader.cancel().catch(() => undefined);
    if (thrown instanceof XmlError) throw thrown;
    throw new XmlError(thrown instanceof Error ? thrown.message : "unreadable body");
  }
  return builder.close();
}

/** The first child of `element` with this local name. */
export function child(element: XmlElement | undefined, name: string): XmlElement | undefined {
  return element?.children.find((c) => c.name === name);
}

/** Every child of `element` with this local name. */
export function children(element: XmlElement | undefined, name: string): XmlElement[] {
  return element ? element.children.filter((c) => c.name === name) : [];
}

/** The element reached by following `path` through first children. */
export function at(element: XmlElement | undefined, ...path: string[]): XmlElement | undefined {
  let current = element;
  for (const name of path) current = child(current, name);
  return current;
}

/** The trimmed text at `path`; `undefined` when the element is missing or its text empty. */
export function textAt(element: XmlElement | undefined, ...path: string[]): string | undefined {
  const text = at(element, ...path)?.text.trim();
  return text === undefined || text === "" ? undefined : text;
}

/** Every descendant of `element` with this local name, in document order. */
export function descendants(element: XmlElement, name: string): XmlElement[] {
  const found: XmlElement[] = [];
  const visit = (current: XmlElement): void => {
    for (const c of current.children) {
      if (c.name === name) found.push(c);
      visit(c);
    }
  };
  visit(element);
  return found;
}
