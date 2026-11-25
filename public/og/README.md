# Open Graph images

Social sharing previews (target **1200×630**). Wired in `lib/site-metadata.ts`.

Next.js file convention images (these are what crawlers actually fetch):

- `app/opengraph-image.jpg`
- `app/twitter-image.jpg`

Public fallbacks:

| File | Used for |
|------|----------|
| `default-v5.jpg` | Site-wide Open Graph / Twitter card fallback |
| `home-v5.jpg` | Homepage — listed first in metadata |

Sources are AI-authored in `scripts/og-sources/`. Resize and publish:

```bash
pnpm brand:assets
```

Brand: navy `#000080` / `#00005c`, cyan accent `#00BFFF`, neutral `#FAFAFB`, wordmark **PHARMEDGE**, CTA chip “Start learning”.
