// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * What akm reads from a Markdown document. The parser decides what is code, a comment, a heading or a link, wherever it
 * stands; nothing else in akm works that out for itself.
 */

import MarkdownIt, { type Token } from "markdown-it";
import { parseFrontmatterBlock } from "./frontmatter";
import type { TocHeading } from "./markdown";
import { fencedCodeIdentifiers, innerFrontmatterEnd } from "./markdown-projection";

/** A parser that reads links and never renders them: a target stays as it is written, whatever its scheme. */
function linkReader() {
  const parser = new MarkdownIt({ html: true });
  parser.normalizeLink = (url) => url;
  parser.validateLink = () => true;
  return parser;
}

const markdown = linkReader();
// Leaves an escape as its own token, which holds both what is written and what it stands for.
markdown.core.ruler.disable("text_join");
// Records where in its passage each inline token starts, which the parser knows and does not pass on.
markdown.inline.State = class extends markdown.inline.State {
  override push(...args: Parameters<InstanceType<typeof markdown.inline.State>["push"]>) {
    const at = this.pos;
    const token = super.push(...args);
    token.meta = { ...token.meta, at };
    return token;
  }
};

// Finds the blocks and leaves their text unread: a question about blocks alone needs no links or emphasis.
const blocksOnly = linkReader();
blocksOnly.core.ruler.enableOnly(["normalize", "block"]);

const startOf = (token: Token) => Number(token.meta?.at);

export interface MarkdownLink {
  /** The target as written. */
  href: string;
  /** Written `[text][label]`, with the target in a definition elsewhere. */
  reference: boolean;
}

export interface MarkdownDocument {
  /** The `#` headings that are not inside a list or quote, by file line. */
  headings: TocHeading[];
  totalLines: number;
  /**
   * The searchable text: prose, headings, link labels and inline code, then the identifiers of the code blocks
   * ({@link fencedCodeIdentifiers}). No link target, HTML tag, comment or literal value from a code block.
   */
  text: string;
  /** The same document line for line, with its Markdown markers and without its code blocks: what fragments are cut from. */
  lines: string;
  /** Inline links and `[text][label]` links, in the order written. An angle-bracketed target is not indexed. */
  links: MarkdownLink[];
  /** The refs that `[[ref]]` and `[[ref|label]]` name. */
  refs: string[];
}

/** The parsed blocks of a file and its lines, with the first `skip` lines blank so that every line number is the file's. */
function parse(lines: string[], skip = 0, parser = markdown): Token[] {
  // A lone carriage return is a line break to the parser and to nothing else that counts lines.
  const source = lines.map((line, index) => (index < skip ? "" : line.replaceAll("\r", " ")));
  return parser.parse(source.join("\n"), {});
}

/** The fenced code blocks of a text, by their first and last line (0-based, both included). */
export function fencedRegions(text: string): Array<{ start: number; end: number }> {
  return parse(text.split(/\r?\n/), 0, blocksOnly).flatMap(({ type, map }) =>
    type === "fence" && map ? [{ start: map[0], end: map[1] - 1 }] : [],
  );
}

/** Read a whole Markdown file. Its frontmatter is not part of the document. */
export function readMarkdown(raw: string): MarkdownDocument {
  const source = raw.split(/\r?\n/);
  const block = parseFrontmatterBlock(raw);
  const bodyStart = innerFrontmatterEnd(source, block?.frontmatter ? block.bodyStartLine - 1 : 0);
  const tokens = parse(source, bodyStart);
  const text: string[] = [];
  const identifiers = new Map<string, string>();
  const lines = source.map(() => "");
  const headings: TocHeading[] = [];
  const links: MarkdownLink[] = [];
  const refs: string[] = [];

  /** Add a passage of text that starts on `line`. The text of an HTML block (`html`) has no Markdown links. */
  const readPassage = ({ content, children }: Token, line: number, html = false) => {
    const written = content.split("\n");
    let at = line;
    let read = 0;
    let plain = "";
    let autolink = false;
    const add = (visible: string, marked = visible) => {
      plain += visible;
      if (!lines[at]) {
        if (!marked.trim()) return;
        // What stands before the text on its line: the markers of the list, quote or heading it is in.
        lines[at] = source[at]!.slice(0, Math.max(0, source[at]!.lastIndexOf(written[at - line]!.trim())));
      }
      lines[at] += marked;
    };
    const readTokens = (inline: Token[], imageLabel: boolean) => {
      for (const token of inline) {
        if (token.type === "link_open") autolink = token.info === "auto";
        else if (token.type === "link_close") autolink = false;
        else if (autolink) continue;
        else if (token.type === "text") add(token.content);
        else if (token.type === "text_special") add(token.content, token.markup);
        else if (token.type === "code_inline") add(token.content, token.markup + token.content + token.markup);
        else if (token.type === "image") readTokens(token.children ?? [], true);
        else if (token.type === "softbreak" || token.type === "hardbreak") {
          add(" ");
          if (imageLabel) continue;
          const end = content.indexOf("\n", startOf(token)) + 1;
          at += content.slice(read, end).split("\n").length - 1;
          read = end;
        } else if (token.type === "html_inline") add(" ");
        else add("", token.markup);
      }
    };
    readTokens(children ?? [], false);
    text.push(plain);
    if (!html) readLinks(content, children ?? []);
  };

  const readLinks = (content: string, inline: Token[]) => {
    const open: Token[] = [];
    for (const token of inline) {
      if (token.type === "text") {
        for (const [, ref] of token.content.matchAll(/\[\[([^\]|\n]+)(?:\|[^\]\n]*)?\]\]/g)) refs.push(ref!.trim());
      } else if (token.type === "link_open") open.push(token);
      else if (token.type === "link_close") {
        const href = open.pop()?.attrGet("href");
        // How the link goes on after its label.
        const form = /^\](?:(\((?!\s*<))|\[[^\]])/.exec(content.slice(startOf(token), startOf(token) + 200));
        if (typeof href === "string" && form) links.push({ href, reference: form[1] === undefined });
      }
    }
  };

  let row = 0;
  tokens.forEach((token, index) => {
    const line = token.map?.[0] ?? row;
    if (token.type === "inline") readPassage(token, line);
    else if (token.type === "heading_open" && token.level === 0 && token.markup.startsWith("#")) {
      const title = tokens[index + 1]!.content;
      if (title) headings.push({ level: token.markup.length, text: title, line: line + 1 });
    } else if (token.type === "fence" || token.type === "code_block") {
      for (const identifier of token.content.split("\n").flatMap((code) => fencedCodeIdentifiers(code).split(/\s+/))) {
        if (identifier) identifiers.set(identifier.toLowerCase(), identifier);
      }
    } else if (token.type === "html_block") {
      // A comment that is never closed runs to the end of the file.
      const comment = token.content.trimStart().startsWith("<!--") && !token.content.includes("-->");
      if (!comment) readPassage(markdown.parseInline(token.content, {})[0]!, line, true);
    } else if (token.type === "tr_open") row = line;
    else if (token.type === "th_open" || token.type === "td_open") lines[row] += lines[row] ? " | " : "| ";
    else if (token.type === "tr_close") lines[row] += " |";
    else if (token.type === "thead_close") lines[row + 1] = source[row + 1]!.trim();
  });

  return {
    headings,
    totalLines: source.length,
    // Identifiers follow the prose, so an embedding input cut at its end keeps the prose.
    text: [...text, ...identifiers.values()].join(" ").replace(/\s+/g, " ").trim(),
    lines: lines.map((line) => line.trimEnd()).join("\n"),
    links,
    refs,
  };
}

/** The relative links to other Markdown files among `links`: each as written, and its parts. */
export function relativeFileLinks(links: MarkdownLink[]): Array<{ raw: string; file: string; fragment?: string }> {
  return links.flatMap(({ href: raw, reference }) => {
    if (reference || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(raw)) return [];
    const [file, fragment] = raw.split("#", 2);
    if (!file?.toLowerCase().endsWith(".md") || file.startsWith("/")) return [];
    try {
      return [{ raw, file: decodeURIComponent(file), ...(fragment ? { fragment } : {}) }];
    } catch {
      return [];
    }
  });
}
