import { ReleaseMarkdown, releaseSections } from '../lib/release-markdown.tsx';
import { categoryLabel, formatReleaseDate, type PublicRelease } from '../../shared/releases.ts';

export function ReleaseCategories({ categories }: { categories: PublicRelease['categories'] }) {
  if (!categories.length) return null;
  return (
    <ul className="mk-release__categories" aria-label="Categories">
      {categories.map(category => <li key={category}>{categoryLabel(category)}</li>)}
    </ul>
  );
}

export function ReleaseHighlights({ highlights }: { highlights?: PublicRelease['highlights'] | null }) {
  const list = highlights ?? [];
  if (!list.length) return null;
  return (
    <section className="mk-release__highlights" aria-labelledby="mk-release-highlights">
      <h2 id="mk-release-highlights">What changed</h2>
      <ul>
        {list.map(highlight => <li key={highlight}>{highlight}</li>)}
      </ul>
    </section>
  );
}

export function ReleaseContents({ body }: { body: string }) {
  const sections = releaseSections(body).filter(section => section.level === 2);
  if (sections.length < 3) return null;
  return (
    <nav className="mk-release__contents" aria-labelledby="mk-release-contents">
      <h2 id="mk-release-contents">In this release</h2>
      <ul>
        {sections.map(section => (
          <li key={section.id}><a href={`#${section.id}`}>{section.title}</a></li>
        ))}
      </ul>
    </nav>
  );
}

export function ReleaseArticle({ release }: { release: PublicRelease }) {
  return (
    <div className="mk-release">
      <div className="mk-release__meta">
        <span className="mk-release__date">{formatReleaseDate(release.releaseDate)}</span>
        <ReleaseCategories categories={release.categories} />
      </div>
      {release.audience && (
        <p className="mk-release__audience"><span className="mk-release__audience-label">Who this is for</span> {release.audience}</p>
      )}
      {release.heroImageUrl && (
        <figure className="mk-release__media">
          <img src={release.heroImageUrl} alt={`Screenshot for ${release.title}`} loading="lazy" />
        </figure>
      )}
      <ReleaseHighlights highlights={release.highlights} />
      <ReleaseContents body={release.body} />
      <ReleaseMarkdown body={release.body} className="mk-release__body" />
      {release.links.length > 0 && (
        <nav className="mk-release__links" aria-label="Links for this release">
          <h2>Links</h2>
          <ul>
            {release.links.map(link => {
              const external = !link.url.startsWith('/');
              return (
                <li key={link.url}>
                  <a href={link.url} {...(external ? { target: '_blank', rel: 'noreferrer noopener' } : {})}>{link.label}</a>
                </li>
              );
            })}
          </ul>
        </nav>
      )}
    </div>
  );
}
