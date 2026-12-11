import { SitePage, SiteToc } from './SitePage.tsx';

type Section = { readonly heading: string; readonly body: readonly string[] };

const slug = (heading: string) => heading.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function Paragraph({ text, email }: { text: string; email: string }) {
  if (!text.includes(email)) return <p>{text}</p>;
  const [before, after] = text.split(email);
  return <p>{before}<a href={`mailto:${email}`}>{email}</a>{after}</p>;
}

/** Terms and Privacy, laid out like Lumo's legal pages. The words come from src/shared/content and stay as written. */
export function SiteLegal({ title, intro, updated, email, sections }: {
  title: string; intro: string; updated: string; email: string; sections: readonly Section[];
}) {
  return (
    <SitePage title={title} intro={intro} updated={updated}>
      <div className="sp-prose">
        <p>Questions about this page? Email <a href={`mailto:${email}`}>{email}</a>.</p>
        <SiteToc items={sections.map(section => ({ id: slug(section.heading), label: section.heading }))} />
        <article>
          {sections.map(section => (
            <section key={section.heading} aria-labelledby={slug(section.heading)}>
              <h2 id={slug(section.heading)}>{section.heading}</h2>
              {section.body.map(text => <Paragraph key={text.slice(0, 48)} text={text} email={email} />)}
            </section>
          ))}
        </article>
      </div>
    </SitePage>
  );
}
