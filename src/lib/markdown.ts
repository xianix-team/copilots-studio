import { Marked, type Tokens } from "marked";

/**
 * Renders an inspection report's markdown to HTML at build time.
 *
 * - Raw HTML in the markdown is shown as text, never rendered, so a report can't inject markup or scripts.
 * - Links resolve against the report's location on GitHub; only http(s), mailto and #anchors become links.
 * - The report's own H1 is dropped (the page has its own header). H2s get ids and make the contents list.
 * - Finding headings like "3. [Medium] Title" get a severity badge.
 * - Tables are wrapped so wide ones scroll sideways instead of breaking the layout.
 */

export type TocItem = { id: string; text: string };

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/&[a-z#0-9]+;/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80) || "section";

const SEVERITY = /^(\d+\.\s*)?\[(Critical|High|Medium|Low)\]\s*/;

export function renderReport(markdown: string, baseUrl: string) {
  const toc: TocItem[] = [];
  const used = new Set<string>();
  const uniqueId = (text: string) => {
    let id = slugify(text);
    for (let i = 2; used.has(id); i++) id = `${slugify(text)}-${i}`;
    used.add(id);
    return id;
  };

  const safeHref = (href: string) => {
    if (href.startsWith("#")) return href;
    try {
      const url = new URL(href, baseUrl);
      return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.href : null;
    } catch {
      return null;
    }
  };

  const marked = new Marked({ gfm: true });
  marked.use({
    renderer: {
      html(token: Tokens.HTML | Tokens.Tag) {
        return escapeHtml(token.text);
      },
      heading(token: Tokens.Heading) {
        if (token.depth === 1) return "";
        const inner = this.parser.parseInline(token.tokens);
        const plainText = token.text.replace(/[*_`]/g, "");
        const id = uniqueId(plainText.replace(SEVERITY, ""));
        if (token.depth === 2) toc.push({ id, text: plainText.replace(/^Appendix\s+[—–-]\s+/, "Appendix: ") });
        const m = token.depth === 3 ? inner.match(SEVERITY) : null;
        const body = m
          ? `${m[1] ? `<span class="finding-n">${m[1].trim()}</span> ` : ""}<span class="sev sev-${m[2].toLowerCase()}">${m[2]}</span> ${inner.slice(m[0].length)}`
          : inner;
        return `<h${token.depth} id="${id}"${m ? ` class="finding"` : ""}>${body}</h${token.depth}>\n`;
      },
      link(token: Tokens.Link) {
        const text = this.parser.parseInline(token.tokens);
        const href = safeHref(token.href);
        if (!href) return text;
        const title = token.title ? ` title="${escapeHtml(token.title)}"` : "";
        return `<a href="${escapeHtml(href)}"${title}>${text}</a>`;
      },
      image(token: Tokens.Image) {
        const href = safeHref(token.href);
        const label = escapeHtml(token.text || "image");
        return href ? `<a href="${escapeHtml(href)}">${label}</a>` : label;
      },
    },
  });

  const html = (marked.parse(markdown, { async: false }) as string)
    // A report opens with one italic line of facts (date, source, target). Show it as a plain meta line.
    .replace(/^\s*<p><em>([\s\S]*?)<\/em><\/p>/, '<p class="meta-line">$1</p>')
    .replace(/<table>/g, '<div class="table-scroll" tabindex="0"><table>')
    .replace(/<\/table>/g, "</table></div>");
  return { html, toc };
}
