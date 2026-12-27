# Same-Machine Same-Command Turbopack Bundle Budget Attribution

- main: `fc9b51f4e` (`C:/Users/88/Desktop/web/wt-main-budget-cmp`, `.next-cmp-main`)
- branch: `66be5ba39` (`C:/Users/88/Desktop/web/wt-command-pwa-a6-1226`, `.next-cmp-a6`)
- routes: main=114, a6=114

## Routes Over Budget (either main or branch)
| Route | Budget (B) | Main (B) | Main vs Budget | A6 (B) | A6 vs Budget | Delta (A6-Main) | Verdict |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| / | 1582080 | 1586036 | +3956 | 1587541 | +5461 | +1505 | BOTH (main stock + branch delta) |
| /site/[id] | 1089536 | 1106546 | +17010 | 1106887 | +17351 | +341 | BOTH (main stock + branch delta) |
| /vm/[mode] | 1584128 | 1587768 | +3640 | 1589273 | +5145 | +1505 | BOTH (main stock + branch delta) |

## Top 20 Routes by |Delta (A6 - Main)|
| Route | Main (B) | A6 (B) | Delta (B) | Budget (B) |
| :--- | ---: | ---: | ---: | ---: |
| /offline | 765522 | 771780 | +6258 | 784384 |
| / | 1586036 | 1587541 | +1505 | 1582080 |
| /vm/[mode] | 1587768 | 1589273 | +1505 | 1584128 |
| /me | 1032648 | 1033408 | +760 | 1085440 |
| /site/[id] | 1106546 | 1106887 | +341 | 1089536 |
| /_not-found | 664360 | 664450 | +90 | 690176 |
| /about | 707331 | 707421 | +90 | 1270784 |
| /admin | 953718 | 953808 | +90 | 971776 |
| /admin/ai | 959982 | 960072 | +90 | 982016 |
| /admin/audit | 878021 | 878111 | +90 | 896000 |
| /admin/categories | 886463 | 886553 | +90 | 906240 |
| /admin/collections | 890980 | 891070 | +90 | 911360 |
| /admin/crawl-ops | 909114 | 909204 | +90 | 927744 |
| /admin/data | 891424 | 891514 | +90 | 910336 |
| /admin/data/link-health | 886514 | 886604 | +90 | 904192 |
| /admin/data/restore | 867071 | 867161 | +90 | 885760 |
| /admin/facets | 889345 | 889435 | +90 | 909312 |
| /admin/jobs | 916957 | 917047 | +90 | 936960 |
| /admin/navigation | 902630 | 902720 | +90 | 923648 |
| /admin/navigation/[id] | 894707 | 894797 | +90 | 916480 |

## Chunk Diffs for /, /vm/[mode], /site/[id]

### /
- total: main=1586036 B (30 chunks, fw=448395 B), a6=1587541 B (32 chunks, fw=448395 B), delta=1505 B
- removed chunks (6, sum=457506 B):
  - -205575 B static/chunks/1eagbzwivpxfu.js src/components/navigation-content.tsx
  - -184423 B static/chunks/1fl-nkfh3ydce.js src/components/navigation-content.tsx
  - -43369 B static/chunks/2m_t-wl_avoy-.js [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/layout-router.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/render-from-template-context.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/client-page.js
  - -17182 B static/chunks/05qw6vn9zy8tg.js [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/layout-router.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/render-from-template-context.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/client-page.js
  - -6179 B static/chunks/34997tjhz5sdq.js src/components/navigation-content.tsx
  - -778 B static/chunks/0c1t9g3x42k99.js src/app/not-found-client.tsx
- added chunks (8, sum=459011 B):
  - +167695 B static/chunks/0a7pyjkxgmspz.js src/components/navigation-content.tsx
  - +167128 B static/chunks/1wrir-oiqbaic.js src/components/navigation-content.tsx
  - +43426 B static/chunks/0hw7qmy2rzcd_.js [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/layout-router.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/render-from-template-context.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/client-page.js
  - +31750 B static/chunks/3fisaxoj3j2jd.js src/components/navigation-content.tsx
  - +24840 B static/chunks/2qggwcz196xyj.js src/components/navigation-content.tsx
  - +17215 B static/chunks/2pyy18qjw3e20.js [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/layout-router.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/render-from-template-context.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/client-page.js
  - +6179 B static/chunks/1ol-vp774al3w.js src/components/navigation-content.tsx
  - +778 B static/chunks/0lcxwk6ev0iis.js src/app/not-found-client.tsx

### /vm/[mode]
- total: main=1587768 B (31 chunks, fw=448395 B), a6=1589273 B (33 chunks, fw=448395 B), delta=1505 B
- removed chunks (6, sum=457506 B):
  - -205575 B static/chunks/1eagbzwivpxfu.js src/components/navigation-content.tsx
  - -184423 B static/chunks/1fl-nkfh3ydce.js src/components/navigation-content.tsx
  - -43369 B static/chunks/2m_t-wl_avoy-.js [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/layout-router.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/render-from-template-context.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/client-page.js
  - -17182 B static/chunks/05qw6vn9zy8tg.js [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/layout-router.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/render-from-template-context.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/client-page.js
  - -6179 B static/chunks/34997tjhz5sdq.js src/components/navigation-content.tsx
  - -778 B static/chunks/0c1t9g3x42k99.js src/app/not-found-client.tsx
- added chunks (8, sum=459011 B):
  - +167695 B static/chunks/0a7pyjkxgmspz.js src/components/navigation-content.tsx
  - +167128 B static/chunks/1wrir-oiqbaic.js src/components/navigation-content.tsx
  - +43426 B static/chunks/0hw7qmy2rzcd_.js [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/layout-router.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/render-from-template-context.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/client-page.js
  - +31750 B static/chunks/3fisaxoj3j2jd.js src/components/navigation-content.tsx
  - +24840 B static/chunks/2qggwcz196xyj.js src/components/navigation-content.tsx
  - +17215 B static/chunks/2pyy18qjw3e20.js [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/layout-router.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/render-from-template-context.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/client-page.js
  - +6179 B static/chunks/1ol-vp774al3w.js src/components/navigation-content.tsx
  - +778 B static/chunks/0lcxwk6ev0iis.js src/app/not-found-client.tsx

### /site/[id]
- total: main=1106546 B (25 chunks, fw=448395 B), a6=1106887 B (25 chunks, fw=448395 B), delta=341 B
- removed chunks (5, sum=251538 B):
  - -96393 B static/chunks/0j-mzkwn1u3rj.js src/components/site-detail-view.tsx, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/client/app-dir/link.js, [project]/node_modules/.pnpm/lucide-react@1.94.0_@types+react@19.3.4_react@19.3.1/node_modules/lucide-react/dist/esm/Icon.mjs
  - -93816 B static/chunks/1z_b_e0d8w5n5.js src/components/site-detail-view.tsx, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/client/app-dir/link.js, [project]/node_modules/.pnpm/lucide-react@1.94.0_@types+react@19.3.4_react@19.3.1/node_modules/lucide-react/dist/esm/Icon.mjs
  - -43369 B static/chunks/2m_t-wl_avoy-.js [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/layout-router.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/render-from-template-context.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/client-page.js
  - -17182 B static/chunks/05qw6vn9zy8tg.js [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/layout-router.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/render-from-template-context.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/client-page.js
  - -778 B static/chunks/0c1t9g3x42k99.js src/app/not-found-client.tsx
- added chunks (5, sum=251879 B):
  - +102360 B static/chunks/02gscinv9gjwq.js src/components/site-detail-view.tsx, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/client/app-dir/link.js, [project]/node_modules/.pnpm/lucide-react@1.94.0_@types+react@19.3.4_react@19.3.1/node_modules/lucide-react/dist/esm/Icon.mjs
  - +88100 B static/chunks/1x-axvrw8bmtn.js src/components/site-detail-view.tsx, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/client/app-dir/link.js, [project]/node_modules/.pnpm/lucide-react@1.94.0_@types+react@19.3.4_react@19.3.1/node_modules/lucide-react/dist/esm/Icon.mjs
  - +43426 B static/chunks/0hw7qmy2rzcd_.js [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/layout-router.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/render-from-template-context.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/client-page.js
  - +17215 B static/chunks/2pyy18qjw3e20.js [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/layout-router.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/render-from-template-context.js, [project]/node_modules/.pnpm/next@16.5.3_@babel+core@7.2_cfbe17ff90993bf80e4eefaf2290c09b/node_modules/next/dist/esm/client/components/client-page.js
  - +778 B static/chunks/0lcxwk6ev0iis.js src/app/not-found-client.tsx