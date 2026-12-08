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

`_headers` sets security headers in the format Cloudflare Pages and Netlify
read. On another host, set the same headers in its own configuration.

Every download button points to `/download/`, which says Albarque is coming
soon. At launch, replace the "Coming soon" labels there with links to
`https://github.com/SYU8384/albarque/releases/latest`, and add a source-code
link to the footers once the repository is public.

The privacy policy is the page Google's OAuth verification checks. Keep its
Google user data section in step with the scopes the app requests
(`src/lib/server/gmail-oauth.ts`, `src/lib/server/mail-oauth.ts`,
`src/lib/server/calendar-connector.ts`), and update its date when it changes.

The hero picture is `assets/hero-*.webp` (800, 1200 and 1774 px wide) with
`assets/hero-1774.jpg` as the fallback and social preview image. To change it,
regenerate all four from one source and keep `--banner-sky` in `styles.css`
matched to the colour at the picture's top edge.
