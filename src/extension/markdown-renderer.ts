import MarkdownIt from 'markdown-it';

const markdown = new MarkdownIt({ html: false, linkify: true, typographer: false });

/**
 * Renders Markdown source to HTML for the reading view.
 * Raw HTML in the source is escaped. V1 adds `data-line` source mapping here.
 */
export function renderMarkdown(source: string): string {
  return markdown.render(source);
}
