import { Fragment, memo, type ReactNode } from 'react';
import { Lexer, type MarkedToken, type Token } from 'marked';

// Only render the known token types as React nodes. Agent output must never
// inject HTML, load tracking images or trigger local protocol handlers.
function publicLink(href: string) {
  try {
    const url = new URL(href);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* Incomplete links are common in streamed replies. */ }
}

function renderTokens(tokens: Token[], depth = 0): ReactNode {
  if (depth > 30) return tokens.map(token => token.raw).join('');
  const children = (items: Token[]) => renderTokens(items, depth + 1);
  return tokens.map((item, index) => {
    const t = item as MarkedToken;
    switch (t.type) {
      case 'space': case 'def': return null;
      case 'br': return <br key={index} />;
      case 'hr': return <hr key={index} />;
      case 'heading': {
        const Tag = t.depth === 1 ? 'h3' : t.depth === 2 ? 'h4' : 'h5';
        return <Tag key={index}>{children(t.tokens)}</Tag>;
      }
      case 'paragraph': return <p key={index}>{children(t.tokens)}</p>;
      case 'blockquote': return <blockquote key={index}>{children(t.tokens)}</blockquote>;
      case 'list': {
        const Tag = t.ordered ? 'ol' : 'ul';
        return <Tag key={index} start={typeof t.start === 'number' ? t.start : undefined}>
          {t.items.map((li, j) => <li key={j}>{children(li.tokens)}</li>)}
        </Tag>;
      }
      case 'checkbox': return <span key={index}>{t.checked ? '☑ ' : '☐ '}</span>;
      case 'table':
        return <div className="chat-table" key={index}><table>
          <thead><tr>{t.header.map((c,j) => <th key={j} scope="col">{children(c.tokens)}</th>)}</tr></thead>
          <tbody>{t.rows.map((row,i) => <tr key={i}>{row.map((c,j) =>
            <td key={j} style={{textAlign: t.align[j] ?? undefined}}>{children(c.tokens)}</td>)}</tr>)}</tbody>
        </table></div>;
      case 'codespan': return <code key={index}>{t.text}</code>;
      case 'code': return <pre key={index}><code>{t.text}</code></pre>;
      case 'strong': return <strong key={index}>{children(t.tokens)}</strong>;
      case 'em': return <em key={index}>{children(t.tokens)}</em>;
      case 'del': return <del key={index}>{children(t.tokens)}</del>;
      case 'link': case 'image': {
        const url = publicLink(t.href);
        const label = t.type === 'image' ? t.text || '打开图片' : children(t.tokens);
        return url ? <a href={url} target="_blank" rel="noopener noreferrer" key={index}>{label}</a>
          : <Fragment key={index}>{label}</Fragment>;
      }
      case 'text': return t.tokens ? children(t.tokens) : t.text;
      case 'escape': return t.text;
      default: return item.raw;
    }
  });
}

function markdown(text: string) {
  try { return renderTokens(Lexer.lex(text, { gfm: true, breaks: true })); }
  catch { return text; }
}

export const ChatMarkdown = memo(function ChatMarkdown({ text }: { text: string }) {
  // Keep short protocol annotations out of the main sentence. The full,
  // unmodified message is always available, including IDs needed for support.
  const compact = /[`]|^ {4}/m.test(text) ? text : text.replace(
    /[（(](?:calibratedScore\s*[:：=]\s*\d+|proposal_[a-z0-9]{12,})[^()（）\n]{0,180}[）)]/gi, '',
  );
  const folded = compact !== text && !!compact.trim();
  return <div className="chat-markdown">
    {markdown(folded ? compact : text)}
    {folded && <details className="chat-raw-details">
      <summary>查看原始回复</summary>
      <div>{markdown(text)}</div>
    </details>}
  </div>;
});
