import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { changelogCardUrl, formatReleaseDate, loadPublishedRelease, loadPublishedReleases, RELEASE_CATEGORIES, type PublicRelease, type ReleaseCategory } from '../../shared/releases.ts';
import { filterReleases, groupReleasesByDate, type ReleaseCategoryFilter } from '../lib/release-search.ts';
import { ReleaseArticle, ReleaseCategories } from './ReleaseArticle.tsx';
import { HubShell } from './HubShell.tsx';
import { releaseSchema } from './usePageMeta.ts';

function CopyLinkButton({ url }: { url: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');

  const copy = useCallback(async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(url);
      setState('copied');
    } catch {
      setState('failed');
    }
  }, [url]);

  return (
    <div className="mk-release__share">
      <button type="button" className="mk-button mk-button--secondary" onClick={() => void copy()}>
        Copy link
      </button>
      <span className="mk-release__share-url">{url}</span>
      <span role="status" aria-live="polite" className="mk-release__share-state">
        {state === 'copied' ? 'Link copied.' : state === 'failed' ? 'Copying failed. Select the link and copy it manually.' : ''}
      </span>
    </div>
  );
}

function FeaturedRelease({ release }: { release: PublicRelease }) {
  const [cardFailed, setCardFailed] = useState(false);
  const highlights = (release.highlights ?? []).slice(0, 3);

  return (
    <article className="mk-changes-hero">
      <div className="mk-changes-hero__body">
        <p className="mk-changes-hero__label">
          <span className="mk-changes-hero__flag">Latest release</span>
          <span>{formatReleaseDate(release.releaseDate)}</span>
        </p>
        <h2 className="mk-changes-hero__title">
          <Link to={`/changelog/${release.slug}`}>{release.title}</Link>
        </h2>
        <p className="mk-changes-hero__summary">{release.summary}</p>
        {highlights.length > 0 && (
          <ul className="mk-changes-hero__highlights">
            {highlights.map(highlight => <li key={highlight}>{highlight}</li>)}
          </ul>
        )}
        <div className="mk-changes-hero__cta">
          <Link className="mk-button" to={`/changelog/${release.slug}`}>Read the release →</Link>
          <ReleaseCategories categories={release.categories} />
        </div>
      </div>
      {!cardFailed && (
        <figure className="mk-changes-hero__media">
          <img
            src={changelogCardUrl(release.slug)}
            alt={`The card for ${release.title}`}
            loading="lazy"
            onError={() => setCardFailed(true)}
          />
        </figure>
      )}
    </article>
  );
}

function ReleaseRow({ release }: { release: PublicRelease }) {
  return (
    <li className="mk-changes-item">
      <span className="mk-changes-item__dot" aria-hidden="true" />
      <div className="mk-changes-item__body">
        <p className="mk-changes-item__date">
          <time dateTime={release.releaseDate ?? undefined}>{formatReleaseDate(release.releaseDate)}</time>
        </p>
        <h3 className="mk-changes-item__title">
          <Link to={`/changelog/${release.slug}`}>{release.title}</Link>
        </h3>
        <p className="mk-changes-item__summary">{release.summary}</p>
        <ReleaseCategories categories={release.categories} />
      </div>
    </li>
  );
}

export function ChangelogPage() {
  const [state, setState] = useState<{ status: 'loading' } | { status: 'ready'; releases: PublicRelease[]; live: boolean }>({ status: 'loading' });
  const [params, setParams] = useSearchParams();

  const query = params.get('q') ?? '';
  const categoryParam = params.get('c') ?? 'all';
  const category: ReleaseCategoryFilter = (RELEASE_CATEGORIES as readonly string[]).includes(categoryParam)
    ? categoryParam as ReleaseCategory
    : 'all';

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    loadPublishedReleases(controller.signal).then(result => {
      if (!active) return;
      setState({ status: 'ready', releases: result.releases, live: result.live });
    });
    return () => { active = false; controller.abort(); };
  }, []);

  const writeParams = useCallback((nextQuery: string, nextCategory: ReleaseCategoryFilter) => {
    const next = new URLSearchParams();
    if (nextQuery.trim()) next.set('q', nextQuery.trim());
    if (nextCategory !== 'all') next.set('c', nextCategory);
    setParams(next, { replace: true });
  }, [setParams]);

  const visible = useMemo(
    () => (state.status === 'ready' ? filterReleases(state.releases, query, category) : []),
    [state, query, category],
  );
  const groups = useMemo(() => groupReleasesByDate(visible), [visible]);
  const featured = state.status === 'ready' && state.releases.length > 0 ? state.releases[0] : null;
  const searching = query.trim().length > 0 || category !== 'all';

  return (
    <HubShell
      path="/changelog"
      title="Changelog · what Intake shipped | Intake"
      description="Every Intake release with its own permanent page: what changed, why it matters, and how to use it. Launch, Google Forms and Typeform creation, the developer platform, and everything since."
      eyebrow="CHANGELOG"
      heading={<>What shipped, and what is next.</>}
      lede="New capabilities land every week. This page is the record, and the update list hears about each one first."
      analyticsPath="/changelog"
      image={changelogCardUrl()}
    >
      <section className="mk-section" aria-label="The latest release">
        <div className="mk-container">
          {state.status === 'loading' && (
            <div className="mk-changes-hero mk-changes-hero--loading" aria-busy="true">
              <span className="mk-skeleton-line" /><span className="mk-skeleton-line short" />
            </div>
          )}
          {featured && <FeaturedRelease release={featured} />}
        </div>
      </section>

      <section className="mk-section" aria-label="Every release">
        <div className="mk-container">
          {state.status === 'ready' && !state.live && (
            <p className="mk-changelog__notice" role="status">
              Releases aren't available right now. Try again in a moment.
            </p>
          )}

          <div className="mk-changes-tools">
            <div className="mk-changes-search">
              <label className="mk-visually-hidden" htmlFor="mk-changes-search-input">Search the releases</label>
              <input
                id="mk-changes-search-input"
                type="search"
                className="mk-changes-search__input"
                placeholder="Search releases: inbox, Typeform, credits…"
                value={query}
                autoComplete="off"
                onChange={event => writeParams(event.target.value, category)}
              />
            </div>
            <div className="mk-changes-filters" role="group" aria-label="Filter by kind of release">
              {(['all', ...RELEASE_CATEGORIES] as ReleaseCategoryFilter[]).map(option => (
                <button
                  key={option}
                  type="button"
                  className="mk-changes-filter"
                  aria-pressed={category === option}
                  onClick={() => writeParams(query, option)}
                >
                  {option === 'all' ? 'Everything' : option}
                </button>
              ))}
            </div>
          </div>

          {state.status === 'loading' && (
            <ol className="mk-changes-list" aria-busy="true" aria-label="Loading releases">
              {[0, 1, 2].map(index => (
                <li key={index} className="mk-changes-item mk-changes-item--loading">
                  <span className="mk-skeleton-line" /><span className="mk-skeleton-line short" />
                </li>
              ))}
            </ol>
          )}

          {state.status === 'ready' && state.releases.length === 0 && (
            <div className="mk-empty">
              <strong>No releases have been published yet.</strong>
              <p>The first one will appear here as soon as it ships.</p>
            </div>
          )}

          {state.status === 'ready' && state.releases.length > 0 && visible.length === 0 && (
            <div className="mk-empty">
              <strong>Nothing matched{query.trim() ? ` “${query.trim()}”` : ' that filter'}.</strong>
              <p>Try a shorter word, or clear the search to see every release again.</p>
              <p>
                <button type="button" className="mk-button mk-button--secondary" onClick={() => writeParams('', 'all')}>
                  Show every release
                </button>
              </p>
            </div>
          )}

          {state.status === 'ready' && visible.length > 0 && (
            <>
              <p className="mk-changes-count" role="status">
                {searching
                  ? `${visible.length} of ${state.releases.length} releases`
                  : `${state.releases.length} releases`}
              </p>
              {groups.map(group => (
                <section key={group.date} className="mk-changes-group" aria-label={formatReleaseDate(group.date)}>
                  <h2 className="mk-changes-group__date">{formatReleaseDate(group.date)}</h2>
                  <ol className="mk-changes-list">
                    {group.releases.map(release => <ReleaseRow key={release.slug} release={release} />)}
                  </ol>
                </section>
              ))}
            </>
          )}
        </div>
      </section>
    </HubShell>
  );
}

export function ReleaseDetailPage() {
  const { slug = '' } = useParams();
  const [state, setState] = useState<
    | { status: 'loading' }
    | { status: 'ready'; release: PublicRelease }
    | { status: 'missing' }
    | { status: 'unavailable' }
  >({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState({ status: 'loading' });
    loadPublishedRelease(slug, controller.signal).then(result => {
      if (!active) return;
      if (result === undefined) setState({ status: 'unavailable' });
      else if (result === null) setState({ status: 'missing' });
      else setState({ status: 'ready', release: result });
    });
    return () => { active = false; controller.abort(); };
  }, [slug]);

  if (state.status === 'loading') {
    return (
      <HubShell path={`/changelog/${slug}`} title="Loading release · Intake changelog" description="Loading this release from the Intake changelog." eyebrow="CHANGELOG" heading={<>Loading the release…</>} lede="Fetching the full notes for this release.">
        <section className="mk-section" aria-label="Release">
          <div className="mk-container"><div className="mk-changelog__skeleton"><span className="mk-skeleton-line" /><span className="mk-skeleton-line short" /></div></div>
        </section>
      </HubShell>
    );
  }

  if (state.status === 'missing') {
    return (
      <HubShell path={`/changelog/${slug}`} title="Release not found · Intake changelog" description="That release is not part of the public changelog." eyebrow="CHANGELOG" heading={<>That release is not here.</>} lede="It may have been renamed, or it may never have been published. Everything that has shipped is on the changelog index.">
        <section className="mk-section" aria-label="Release not found">
          <div className="mk-container">
            <p><Link to="/changelog" className="mk-button mk-button--secondary">Back to the changelog</Link></p>
          </div>
        </section>
      </HubShell>
    );
  }

  if (state.status === 'unavailable') {
    return (
      <HubShell path={`/changelog/${slug}`} title="Changelog unavailable · Intake" description="The Intake changelog could not be loaded just now." eyebrow="CHANGELOG" heading={<>The changelog could not be loaded.</>} lede="Nothing is shown rather than something guessed. Try again in a moment.">
        <section className="mk-section" aria-label="Changelog unavailable">
          <div className="mk-container">
            <p><Link to="/changelog" className="mk-button mk-button--secondary">Back to the changelog</Link></p>
          </div>
        </section>
      </HubShell>
    );
  }

  const release = state.release;
  const path = `/changelog/${release.slug}`;
  const canonicalUrl = typeof window === 'undefined' ? path : `${window.location.origin}${path}`;

  return (
    <HubShell
      path={path}
      title={`${release.title} · Intake changelog`}
      description={release.summary}
      eyebrow="CHANGELOG"
      heading={<>{release.title}</>}
      lede={release.summary}
      article={{ publishedTime: release.publishedAt }}
      image={release.heroImageUrl ?? changelogCardUrl(release.slug)}
      schema={releaseSchema({
        path,
        name: release.title,
        description: release.summary,
        publishedTime: release.publishedAt,
      })}
    >
      <section className="mk-section" aria-label="Release">
        <div className="mk-container">
          <ReleaseArticle release={release} />
          <CopyLinkButton url={canonicalUrl} />
          <p className="mk-release__back"><Link to="/changelog">← Back to the changelog</Link></p>
        </div>
      </section>
    </HubShell>
  );
}

