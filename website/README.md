# albarque.com

The public website: plain HTML, CSS and a little JavaScript, with no build step
and no third-party requests. Any static host can serve this folder as it is.

Preview it from this folder:

```sh
python -m http.server 4173
```

| Path | Page |
| --- | --- |
| `/` | Home: what Albarque is, with and without AI, how it uses Gmail data, downloads |
| `/download/` | Download page. Until the first public release it is a "coming soon" page |
| `/privacy/` | Privacy policy, including the Google user data and Limited Use section |
| `/terms/` | Terms of use |
| `/security/` | Security and how to report a problem |
| `404.html` | Not-found page (most static hosts pick it up by name) |
| `/zh/…`, `/ja/…` | Simplified Chinese and Japanese copies of every page above |

albarque.com is served by a Cloudflare Worker with static assets, configured
in `wrangler.jsonc` at the repository root: Cloudflare's build runs
`npx wrangler deploy` on every push to main. `_headers` sets the security
headers (Workers, Pages and Netlify all read it), `.assetsignore` keeps this
README off the site, and `not_found_handling` serves `404.html`.

Every download button points to `/download/`, which says Albarque is coming
soon. At launch, replace the "Coming soon" labels there with links to
`https://github.com/SYU8384/albarque/releases/latest`, and add a source-code
link to the footers once the repository is public.

Below the stable downloads, a quieter "Other update channels" section links
the Preview and Dev pre-releases on GitHub (docs/maintenance/releases.md).
Keep the main buttons on `/releases/latest`, which only ever points to a
stable release, and keep the note that Dev is only recommended for people who
want to help develop Albarque.

The privacy policy is the page Google's OAuth verification checks. Keep its
Google user data section in step with the scopes the app requests
(`src/lib/server/gmail-oauth.ts`, `src/lib/server/mail-oauth.ts`,
`src/lib/server/calendar-connector.ts`), and update its date when it changes.

The hero picture is `assets/hero-*.webp` (800, 1200 and 1774 px wide) with
`assets/hero-1774.jpg` as the fallback and social preview image. To change it,
regenerate all four from one source and keep `--banner-sky` in `styles.css`
matched to the colour at the picture's top edge.

## Extensions section

The home page's Extensions section (`#extensions`, in all three languages)
uses real screenshots of the app in `assets/extensions/`, named
`<en|zh|ja>-<view>-<width>.webp`. They were taken from `npm run dev:web` with
invented demo data, never real mail, with the app set to each language. Diary
is shown as "Coming soon" because stable builds don't offer it yet (it is in
the unreleased set in `src/lib/server/extensions/catalog.ts`): when it ships,
swap its card for a full showcase like Nutrition and Expense book.

## Languages

Every page exists in English (at the root), Simplified Chinese (`zh/`) and
Japanese (`ja/`). The three copies are plain HTML, so a change to one page has
to be made in all three. Each page lists its translations with `hreflang`
links and has a language switcher in the header. `lang.js` sends a first-time
visitor on an English page to the Chinese or Japanese copy when their browser
prefers that language, and remembers a choice made with the switcher
(localStorage `albarque.lang`). The privacy policy and terms say the English
version prevails, and the privacy policy keeps Google's Limited Use sentence
in English as well.
