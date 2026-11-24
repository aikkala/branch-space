import { useMemo } from 'react';
import { parseMarkdown } from './markdown.js';

function Inline({ nodes }) {
  return nodes.map((n, i) => {
    switch (n.type) {
      case 'text': return n.text;
      case 'break': return <br key={i} />;
      case 'code': return <code key={i}>{n.text}</code>;
      case 'strong': return <strong key={i}><Inline nodes={n.children} /></strong>;
      case 'em': return <em key={i}><Inline nodes={n.children} /></em>;
      case 'del': return <del key={i}><Inline nodes={n.children} /></del>;
      case 'link': return <a key={i} href={n.href} target="_blank" rel="noopener noreferrer"><Inline nodes={n.children} /></a>;
      default: return null;
    }
  });
}

function Blocks({ blocks }) {
  return blocks.map((b, i) => {
    switch (b.type) {
      case 'heading': {
        const H = `h${Math.min(b.level + 2, 6)}`; // inside a chat bubble, even a top heading is a small one
        return <H key={i} className={`md-h md-h${b.level}`}><Inline nodes={b.children} /></H>;
      }
      case 'paragraph': return <p key={i}><Inline nodes={b.children} /></p>;
      case 'rule': return <hr key={i} />;
      case 'code': return <pre key={i} data-lang={b.lang || undefined}><code>{b.text}</code></pre>;
      case 'quote': return <blockquote key={i}><Blocks blocks={b.children} /></blockquote>;
      case 'list': {
        const L = b.ordered ? 'ol' : 'ul';
        return (
          <L key={i} start={b.ordered && b.start !== 1 ? b.start : undefined}>
            {b.items.map((item, j) => <li key={j}><Blocks blocks={item} /></li>)}
          </L>
        );
      }
      case 'table':
        return (
          <div key={i} className="md-table">
            <table>
              <thead>
                <tr>{b.head.map((c, j) => <th key={j} style={{ textAlign: b.aligns[j] ?? undefined }}><Inline nodes={c} /></th>)}</tr>
              </thead>
              <tbody>
                {b.rows.map((row, r) => (
                  <tr key={r}>{row.map((c, j) => <td key={j} style={{ textAlign: b.aligns[j] ?? undefined }}><Inline nodes={c} /></td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      default: return null;
    }
  });
}

/** Markdown text shown as formatted text: headings, lists, code, tables, links. Never raw HTML. */
export function Markdown({ text, className = '' }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return <div className={`md ${className}`.trim()}><Blocks blocks={blocks} /></div>;
}
