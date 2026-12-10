import { type ReactNode } from 'react';
import { isSafeHref, parseReleaseBody, releaseSectionId, releaseSections } from '../../shared/release-notes.ts';

// Security: render to React elements, never an HTML string. Links other than http, https, mailto or same-origin paths stay plain text.

export { releaseSectionId, releaseSections };

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    const token = match[0];
    if (token.startsWith('**')) {
      nodes.push(<strong key={`${keyPrefix}-b${index}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`')) {
      nodes.push(<code key={`${keyPrefix}-c${index}`}>{token.slice(1, -1)}</code>);
    } else {
      const linkMatch = token.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
      const label = linkMatch?.[1] ?? '';
      const href = linkMatch?.[2] ?? '';
      if (href && isSafeHref(href)) {
        const external = !href.startsWith('/');
        nodes.push(
          <a key={`${keyPrefix}-l${index}`} href={href} {...(external ? { target: '_blank', rel: 'noreferrer noopener' } : {})}>
            {label}
          </a>,
        );
      } else {
        nodes.push(label);
      }
    }
    lastIndex = match.index + token.length;
    index += 1;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

export interface ReleaseMarkdownProps {
  body: string;
  className?: string;
}

export function ReleaseMarkdown({ body, className }: ReleaseMarkdownProps) {
  const blocks = parseReleaseBody(body);
  const nodes: ReactNode[] = [];

  blocks.forEach((block, position) => {
    if (block.kind === 'heading') {
      const Tag = block.level === 3 ? 'h3' : 'h2';
      nodes.push(
        <Tag key={`b${position}`} id={block.id}>
          {renderInline(block.text, `h${position}`)}
        </Tag>,
      );
    } else if (block.kind === 'paragraph') {
      nodes.push(<p key={`b${position}`}>{renderInline(block.text, `p${position}`)}</p>);
    } else {
      nodes.push(
        <ul key={`b${position}`}>
          {block.items.map((item, itemPosition) => (
            <li key={`li${itemPosition}`}>{renderInline(item, `li${position}-${itemPosition}`)}</li>
          ))}
        </ul>,
      );
    }
  });

  return <div className={className}>{nodes}</div>;
}
