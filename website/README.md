# albarque.com

The public website: plain HTML, CSS and a little JavaScript, with no build step.

Preview it from this folder:

```sh
python -m http.server 4173
```

To publish, upload this folder to Cloudflare Pages (the domain's DNS is already
on Cloudflare), then add `albarque.com` and `www.albarque.com` as custom domains:

```sh
npx wrangler pages deploy . --project-name albarque
```

The download buttons point to the repository's latest GitHub release.
