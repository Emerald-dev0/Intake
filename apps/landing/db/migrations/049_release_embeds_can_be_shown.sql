-- The "an embedded form can be shown again" release note.
--
-- Public documents now allow themselves to be displayed inside another page, which is what an
-- embed is for and what a preview tool needs. The private document (sign-in, workspace, admin)
-- still refuses. This migration only writes the changelog entry; the deployment rules live in
-- vercel.json and src/app/routes.tsx, and the entry is bundled with the site as well
-- (src/content/changelog.ts).
--
-- Rollback: DELETE FROM release WHERE slug = 'embeds-can-be-shown'; — the entry disappears.
-- No header, route or embed is touched.

INSERT INTO release (id, slug, title, summary, body, categories, status, release_date, links, highlights, audience, published_at, created_at, updated_at)
VALUES (
  'rel_embeds_can_be_shown', 'embeds-can-be-shown', 'An embedded form can be shown again',
  'The snippet the developer console hands you points at a page this site would not allow inside another page. It loads now, and a preview tool can finally show the site instead of a page saying it does not exist.',
  $notes$## The empty box
A published form gets two addresses: one of its own, and one meant to sit inside somebody else’s page. The second is the embed, and the developer console gives you a snippet with it: one iframe tag, pasted wherever the form should appear.
That snippet never worked. The site sent `X-Frame-Options: DENY` on every page it served, and that header is the browser’s instruction not to display this page inside any other page. So the browser refused, and the person who pasted the snippet got an empty box and no explanation.
The header was written for the right reason and applied to the wrong set of pages. Sign-in, the workspace and the admin console should never be displayed inside another site — a page that can be framed is a page where somebody can put an invisible button over a real one. A marketing page and an embed are the opposite: being displayed somewhere else is the entire point.
## What changed
The site now answers in two groups rather than one. Public pages — the homepage, pricing, the changelog, the developer page, a form’s own page and its embed — allow themselves to be displayed. Sign-in, the workspace, the admin console and the API refuse, exactly as before.
The two groups are matched by separate rules instead of one rule with exceptions, so a page cannot accidentally end up in both. The deployment test checks that the two sets do not overlap.
## When a preview tool loads the page
A tool that wants to show the site with different fonts does not send you to the address. It fetches the page and re-serves it under an address of its own, which is the only way it can change the typography. The site then wakes up on a pathname that belongs to the tool, finds none of its own routes there, and — until now — answered “Page not found” while somebody was trying to look at the homepage.
On Intake’s own address, an address that does not exist is still a real not-found page: a mistyped link should say so rather than quietly show the front page. A document being served from another host is the case where the reader is plainly trying to look at the homepage, so that is what they get.
## What is not here yet
A form’s embed still cannot inherit the surrounding page’s colours or fonts; that is a browser rule for a page from another origin, and the theme stays configuration you pass in. There is still no SDK and no API key. And nothing about this makes the workspace framable: that stays closed on purpose.$notes$,
  ARRAY['fix'], 'published', DATE '2026-11-10',
  '[{"label":"Developers","url":"/developers"},{"label":"Changelog","url":"/changelog"}]'::jsonb,
  ARRAY['The snippet for a published form loads in the page you paste it into. It is the same snippet; the site was refusing to be displayed.', 'Intake’s own pages can be shown inside another tool, which is what a font preview or a design review needs.', 'Sign-in, the workspace and the admin console still refuse to be displayed anywhere, and say so in the same response.', 'A page loaded by a preview tool that re-serves it under its own address shows the homepage rather than “Page not found”.'],
  'For anyone who pasted the embed snippet and got an empty box, and for anyone trying to look at Intake inside a preview tool.',
  TIMESTAMPTZ '2026-11-10T12:00:00.000Z', TIMESTAMPTZ '2026-11-10T12:00:00.000Z', TIMESTAMPTZ '2026-11-10T12:00:00.000Z'
)
ON CONFLICT (slug) DO NOTHING;
