# int11 拆分丢弃文件完整清单（2026-12-26）

## 口径与数学对账（全部由 git 命令实算）

- 原巨型分支：`feat/integration11-1225@b9671f27ab6381f5536c51a7748c52e779aab02d`
- 原共同基底：`3836373474ab604082278eaf15d5efac9b380a41`（`git diff --name-only 383637347..b9671f27a` = **408** 个文件）
- 拆分目标基底：`github/main@ca479c8719cf990e0c762f3421f5549592be78c4`（`git diff --name-only github/main..b9671f27a` = **415** 个文件）
- 拆分保留分支：`feat/int11-split-1226@f3bf02b8587f9e6b2ff307203cbbfdb68c11f116`（`git diff --name-only github/main..f3bf02b85` = **21** 个纯净增量文件；返修提交另行回退 `scripts/precompress-static.{mjs,test.ts}` 的 `.br` 死产出）
- **精确丢弃数对账**：`408 - 21 = 387`（Muse 审计口径）；相对最新 `main@ca479c871` 差额另含 **14** 个仅在 `main` 推进中变化的文件（见文末附录），并减去 **7** 个 `b9671f27a` 与 `main` 字节完全一致的重复文件（`CHANGELOG.md`、`home-task-capsule-hub.tsx`、`home-task-capsules.ts`、`task-intel-bar.tsx`、`task-intel/engine.ts`、`task-intel/slots.ts`、`fixtures/task-intel-100-queries.json`），合计 `387 + 14 - 7 = 394`。

## 分类汇总

| 类别 | 文件数 | 丢弃理由 |
| --- | ---: | --- |
| `deploy_relax_excluded` | 1 | 拆出隔离：含首页体积判据放宽（>500000 → >=50000，来源 1f9835303），留待 PR #1652 单独评审，不混入 int11-split |
| `ledger_restored` | 1 | 保留 main 原版：22 条 2026-12-24 到期旧账未在本纯净分支拿到新鲜 junit 复现依据前不清账 |
| `dup_main_1666` | 4 | 与 main 已合入 PR #1666（ad6315c94 首页任务胶囊）重复，以 main 版为准去重 |
| `dup_main_1663` | 6 | 与 main 已合入 PR #1663（42f68e6cd 任务智能2.0 A1）重复，以 main 版为准去重 |
| `superseded_split` | 3 | 冗余拆分丢弃：b9671f27a 在 main 合入 #1663 前临时拆分 catalog.ts；现以 main 版为准去重 |
| `inherited_pr1652` | 372 | 来自 feat/integration10-1225@1336a53f5（PR #1652，1–10 波总汇），由 #1652 独立承接合并，避免 int11 重复携带 |
| **合计（vs 383637347）** | **387** | 零遗漏，以下逐条列出 |

## 逐类完整文件列表（可核查）

### `deploy_relax_excluded`（1 个）

拆出隔离：含首页体积判据放宽（>500000 → >=50000，来源 1f9835303），留待 PR #1652 单独评审，不混入 int11-split。

- `.github/workflows/deploy.yml`

### `ledger_restored`（1 个）

保留 main 原版：22 条 2026-12-24 到期旧账未在本纯净分支拿到新鲜 junit 复现依据前不清账。

- `docs/ci-red-ledger.json`

### `dup_main_1666`（4 个）

与 main 已合入 PR #1666（ad6315c94 首页任务胶囊）重复，以 main 版为准去重。

- `CHANGELOG.md`
- `apps/web-overlay/src/components/home-task-capsule-hub.tsx`
- `apps/web-overlay/src/lib/home-task-capsules.ts`
- `apps/web-overlay/test/home-task-capsule-hub.test.ts`

### `dup_main_1663`（6 个）

与 main 已合入 PR #1663（42f68e6cd 任务智能2.0 A1）重复，以 main 版为准去重。

- `apps/web-overlay/src/components/task-intel-bar.tsx`
- `apps/web-overlay/src/lib/task-intel/catalog.ts`
- `apps/web-overlay/src/lib/task-intel/engine.ts`
- `apps/web-overlay/src/lib/task-intel/slots.ts`
- `apps/web-overlay/test/fixtures/task-intel-100-queries.json`
- `apps/web-overlay/test/task-intel-a1.test.ts`

### `superseded_split`（3 个）

冗余拆分丢弃：b9671f27a 在 main 合入 #1663 前临时拆分 catalog.ts；现以 main 版为准去重。

- `apps/web-overlay/src/lib/task-intel/catalog-part-1.ts`
- `apps/web-overlay/src/lib/task-intel/catalog-part-2.ts`
- `apps/web-overlay/src/lib/task-intel/catalog-part-3.ts`

### `inherited_pr1652`（372 个）

来自 feat/integration10-1225@1336a53f5（PR #1652，1–10 波总汇），由 #1652 独立承接合并，避免 int11 重复携带。

- `.github/workflows/ci.yml`
- `apps/api/src/backup-limits.ts`
- `apps/api/src/jobs.ts`
- `apps/api/src/jobs/tasks/taxonomy-audit.task.ts`
- `apps/api/src/recipes-sanitize.ts`
- `apps/api/src/routes/ai-config.ts`
- `apps/api/src/routes/assets.ts`
- `apps/api/src/routes/backup.ts`
- `apps/api/src/routes/plugins/p4-publish-and-engage.ts`
- `apps/api/src/routes/recipes.ts`
- `apps/api/src/routes/search.ts`
- `apps/api/src/routes/sites.ts`
- `apps/api/src/site-decision.ts`
- `apps/api/src/sites-query.ts`
- `apps/api/src/storage-types.ts`
- `apps/api/src/storage.ts`
- `apps/api/test/assets-coverage.test.ts`
- `apps/api/test/assets-icon-declared.test.ts`
- `apps/api/test/assets-icon-fallback.test.ts`
- `apps/api/test/copilot-grounding.test.ts`
- `apps/api/test/copilot-stream.test.ts`
- `apps/api/test/detail-trust2-1225.test.ts`
- `apps/api/test/jobs-audit-atomicity.test.ts`
- `apps/api/test/marketplace-safety-40.test.ts`
- `apps/api/test/popularity-seed-e2e.test.ts`
- `apps/api/test/silent-catch-guard.test.ts`
- `apps/api/test/site-decision-batch.test.ts`
- `apps/web-overlay/public/brand-icons/artarch-ai.ico`
- `apps/web-overlay/public/brand-icons/artiphoria-ai.png`
- `apps/web-overlay/public/brand-icons/bing-official.ico`
- `apps/web-overlay/public/brand-icons/bing-translator.svg`
- `apps/web-overlay/public/brand-icons/bubbleloop-qipaoyin.png`
- `apps/web-overlay/public/brand-icons/fitten-code.svg`
- `apps/web-overlay/public/brand-icons/flyworks-hifly.webp`
- `apps/web-overlay/public/brand-icons/gemdesign-gemcoder.png`
- `apps/web-overlay/public/brand-icons/jiansheji-cn.ico`
- `apps/web-overlay/public/brand-icons/joyai-labs.png`
- `apps/web-overlay/public/brand-icons/krowork.svg`
- `apps/web-overlay/public/brand-icons/likli-net.png`
- `apps/web-overlay/public/brand-icons/magicstudio-com.svg`
- `apps/web-overlay/public/brand-icons/opendesign-ai.svg`
- `apps/web-overlay/public/brand-icons/pagepop-ai.png`
- `apps/web-overlay/public/brand-icons/pavo-ai-work.svg`
- `apps/web-overlay/public/brand-icons/phind.svg`
- `apps/web-overlay/public/brand-icons/pimento-design.ico`
- `apps/web-overlay/public/brand-icons/prodia-com.svg`
- `apps/web-overlay/public/brand-icons/rhtv-runninghub.ico`
- `apps/web-overlay/public/brand-icons/seedance-ai.ico`
- `apps/web-overlay/public/brand-icons/showrunner-studio.png`
- `apps/web-overlay/public/brand-icons/skildart-cn.svg`
- `apps/web-overlay/public/brand-icons/sl-about-google.png`
- `apps/web-overlay/public/brand-icons/sl-admob-google-com.png`
- `apps/web-overlay/public/brand-icons/sl-adsense-google-com.svg`
- `apps/web-overlay/public/brand-icons/sl-artsandculture-google-com.png`
- `apps/web-overlay/public/brand-icons/sl-baike-baidu-com.png`
- `apps/web-overlay/public/brand-icons/sl-calendar-google-com.svg`
- `apps/web-overlay/public/brand-icons/sl-chat-google-com.svg`
- `apps/web-overlay/public/brand-icons/sl-classroom-google-com.svg`
- `apps/web-overlay/public/brand-icons/sl-colab-research-google-com.ico`
- `apps/web-overlay/public/brand-icons/sl-copilot-microsoft-com.ico`
- `apps/web-overlay/public/brand-icons/sl-docs-google-com.svg`
- `apps/web-overlay/public/brand-icons/sl-drive-google-com.svg`
- `apps/web-overlay/public/brand-icons/sl-e-qq-com.png`
- `apps/web-overlay/public/brand-icons/sl-earth-google-com.ico`
- `apps/web-overlay/public/brand-icons/sl-forms-google-com.svg`
- `apps/web-overlay/public/brand-icons/sl-game-qq-com.ico`
- `apps/web-overlay/public/brand-icons/sl-im-qq-com.svg`
- `apps/web-overlay/public/brand-icons/sl-keep-google-com.svg`
- `apps/web-overlay/public/brand-icons/sl-mail-google-com.svg`
- `apps/web-overlay/public/brand-icons/sl-maps-google-com.png`
- `apps/web-overlay/public/brand-icons/sl-messages-google-com.svg`
- `apps/web-overlay/public/brand-icons/sl-news-qq-com.png`
- `apps/web-overlay/public/brand-icons/sl-one-google-com.png`
- `apps/web-overlay/public/brand-icons/sl-pay-google-com.svg`
- `apps/web-overlay/public/brand-icons/sl-photos-google-com.svg`
- `apps/web-overlay/public/brand-icons/sl-play-google-com-console.png`
- `apps/web-overlay/public/brand-icons/sl-sd-360-cn.ico`
- `apps/web-overlay/public/brand-icons/sl-search-google-com-search-console.png`
- `apps/web-overlay/public/brand-icons/sl-sheets-google-com.svg`
- `apps/web-overlay/public/brand-icons/sl-slides-google-com.svg`
- `apps/web-overlay/public/brand-icons/sl-soft-360-cn.ico`
- `apps/web-overlay/public/brand-icons/sl-store-google-com.png`
- `apps/web-overlay/public/brand-icons/sl-studio-youtube-com.svg`
- `apps/web-overlay/public/brand-icons/sl-tagmanager-google-com.svg`
- `apps/web-overlay/public/brand-icons/sl-tasks-google-com.svg`
- `apps/web-overlay/public/brand-icons/sl-teams-microsoft-com.ico`
- `apps/web-overlay/public/brand-icons/sl-weishi-360-cn.webp`
- `apps/web-overlay/public/brand-icons/sl-www-android-com.png`
- `apps/web-overlay/public/brand-icons/sl-www-appsheet-com.png`
- `apps/web-overlay/public/brand-icons/sl-www-bing-com.svg`
- `apps/web-overlay/public/brand-icons/sl-www-blogger-com.png`
- `apps/web-overlay/public/brand-icons/sl-www-fitbit-com.svg`
- `apps/web-overlay/public/brand-icons/sl-www-google-com-chrome.png`
- `apps/web-overlay/public/brand-icons/sl-www-google-com-shopping.png`
- `apps/web-overlay/public/brand-icons/sl-www-google-com-travel-hotels.png`
- `apps/web-overlay/public/brand-icons/sl-www-google-com-travel.png`
- `apps/web-overlay/public/brand-icons/sl-www-microsoft-com-edge.png`
- `apps/web-overlay/public/brand-icons/sl-www-msn-com.ico`
- `apps/web-overlay/public/brand-icons/sl-www-onedrive-com.ico`
- `apps/web-overlay/public/brand-icons/sl-www-waze-com.ico`
- `apps/web-overlay/public/brand-icons/sl-www-youtubekids-com.png`
- `apps/web-overlay/public/brand-icons/sl-xueshu-baidu-com.ico`
- `apps/web-overlay/public/brand-icons/tavafa-com.svg`
- `apps/web-overlay/public/brand-icons/transpic-ai.png`
- `apps/web-overlay/public/brand-icons/yoco-me.png`
- `apps/web-overlay/scripts/marketplace-filters.test.ts`
- `apps/web-overlay/src/app/api/hub/[...path]/route.ts`
- `apps/web-overlay/src/app/api/revalidate/route.ts`
- `apps/web-overlay/src/app/api/search/route.ts`
- `apps/web-overlay/src/app/api/videos/bili-stream/route.ts`
- `apps/web-overlay/src/app/auth/signin/page.tsx`
- `apps/web-overlay/src/app/category/[slug]/category-board.tsx`
- `apps/web-overlay/src/app/changelog/page.tsx`
- `apps/web-overlay/src/app/en/error.tsx`
- `apps/web-overlay/src/app/en/loading.tsx`
- `apps/web-overlay/src/app/en/page.tsx`
- `apps/web-overlay/src/app/layout.tsx`
- `apps/web-overlay/src/app/page.tsx`
- `apps/web-overlay/src/app/search/page.tsx`
- `apps/web-overlay/src/app/search/search-results-extras.tsx`
- `apps/web-overlay/src/app/search/search-results-support.tsx`
- `apps/web-overlay/src/app/search/search-results.tsx`
- `apps/web-overlay/src/app/site/[id]/page.tsx`
- `apps/web-overlay/src/app/sites/sites-directory.tsx`
- `apps/web-overlay/src/components/appearance-quick-popover.tsx`
- `apps/web-overlay/src/components/category-card-trust-badges.tsx`
- `apps/web-overlay/src/components/category-menu-dropdown.tsx`
- `apps/web-overlay/src/components/category-quick-jump-bar.tsx`
- `apps/web-overlay/src/components/category-site-filter-bar.tsx`
- `apps/web-overlay/src/components/en-international-highlights.tsx`
- `apps/web-overlay/src/components/filter-bar.tsx`
- `apps/web-overlay/src/components/home-capsule-row.tsx`
- `apps/web-overlay/src/components/home-editorial-spotlight.tsx`
- `apps/web-overlay/src/components/horizontal-scroll-fade.tsx`
- `apps/web-overlay/src/components/hub-degraded-notice.tsx`
- `apps/web-overlay/src/components/lazy-mount-section.tsx`
- `apps/web-overlay/src/components/navigation-card-thumbnail.tsx`
- `apps/web-overlay/src/components/navigation-card.tsx`
- `apps/web-overlay/src/components/navigation-category-section-meta.ts`
- `apps/web-overlay/src/components/navigation-category-section-types.ts`
- `apps/web-overlay/src/components/navigation-category-section.tsx`
- `apps/web-overlay/src/components/navigation-content-export.ts`
- `apps/web-overlay/src/components/navigation-content-lazy.tsx`
- `apps/web-overlay/src/components/navigation-content-sidebar.tsx`
- `apps/web-overlay/src/components/navigation-content-support.tsx`
- `apps/web-overlay/src/components/navigation-content.tsx`
- `apps/web-overlay/src/components/navigation-toolbar.tsx`
- `apps/web-overlay/src/components/plugin-market-board.tsx`
- `apps/web-overlay/src/components/plugin-market-constants.ts`
- `apps/web-overlay/src/components/plugins/plugin-install-footer.tsx`
- `apps/web-overlay/src/components/plugins/plugin-install-modal.tsx`
- `apps/web-overlay/src/components/promo-banner.tsx`
- `apps/web-overlay/src/components/search-facet-bar.tsx`
- `apps/web-overlay/src/components/search/search-palette-presentation.tsx`
- `apps/web-overlay/src/components/search/wanted-actions.tsx`
- `apps/web-overlay/src/components/search/zero-result-actions.tsx`
- `apps/web-overlay/src/components/sidebar.tsx`
- `apps/web-overlay/src/components/similar-explorer-storage.ts`
- `apps/web-overlay/src/components/similar-hub-client.tsx`
- `apps/web-overlay/src/components/similar-hub-constants.ts`
- `apps/web-overlay/src/components/similar-sites-explorer.tsx`
- `apps/web-overlay/src/components/site-card.tsx`
- `apps/web-overlay/src/components/site-detail-sparkline.tsx`
- `apps/web-overlay/src/components/site-detail-view.tsx`
- `apps/web-overlay/src/components/site-favicon-gradient.ts`
- `apps/web-overlay/src/components/site-favicon.tsx`
- `apps/web-overlay/src/components/site-screenshot.tsx`
- `apps/web-overlay/src/components/site-signal-meta.tsx`
- `apps/web-overlay/src/components/site-sub-links.tsx`
- `apps/web-overlay/src/components/sites-directory-filterable-grid.tsx`
- `apps/web-overlay/src/components/trust-badge.tsx`
- `apps/web-overlay/src/components/ui/tooltip.tsx`
- `apps/web-overlay/src/components/visual-style-toggle.tsx`
- `apps/web-overlay/src/hooks/favorites-types.ts`
- `apps/web-overlay/src/hooks/useFavorites.ts`
- `apps/web-overlay/src/lib/auth-server-session.ts`
- `apps/web-overlay/src/lib/auth.ts`
- `apps/web-overlay/src/lib/changelog.ts`
- `apps/web-overlay/src/lib/csp-script-hashes.ts`
- `apps/web-overlay/src/lib/detail-gate.ts`
- `apps/web-overlay/src/lib/github.ts`
- `apps/web-overlay/src/lib/home-anonymous-cache.ts`
- `apps/web-overlay/src/lib/homepage-slim.ts`
- `apps/web-overlay/src/lib/modular/category-counts.ts`
- `apps/web-overlay/src/lib/modular/category-index.ts`
- `apps/web-overlay/src/lib/plugins/search-pack-runtime.ts`
- `apps/web-overlay/src/lib/plugins/theme-runtime.ts`
- `apps/web-overlay/src/lib/rest-contracts.generated.ts`
- `apps/web-overlay/src/lib/search-page.ts`
- `apps/web-overlay/src/lib/seo/site-description.ts`
- `apps/web-overlay/src/lib/seo/sitemap-shards.ts`
- `apps/web-overlay/src/lib/server/categories.ts`
- `apps/web-overlay/src/lib/server/hub-session-check.ts`
- `apps/web-overlay/src/lib/server/hub.ts`
- `apps/web-overlay/src/lib/server/me-overview.ts`
- `apps/web-overlay/src/lib/server/search.ts`
- `apps/web-overlay/src/lib/server/similar-fallback-helpers.ts`
- `apps/web-overlay/src/lib/session-governance.ts`
- `apps/web-overlay/src/lib/similar-helpers.ts`
- `apps/web-overlay/src/lib/site-card-text.ts`
- `apps/web-overlay/src/lib/site-decision.ts`
- `apps/web-overlay/src/lib/site-locale/site-locale-label.ts`
- `apps/web-overlay/src/lib/site-locale/site-locale-rank.ts`
- `apps/web-overlay/src/lib/site-locale/site-locale.ts`
- `apps/web-overlay/src/lib/site-signals.ts`
- `apps/web-overlay/src/lib/ssrf-guard.ts`
- `apps/web-overlay/src/lib/ssrf-ip-check.ts`
- `apps/web-overlay/src/lib/ssrf-types.ts`
- `apps/web-overlay/src/lib/storage-adapter.ts`
- `apps/web-overlay/src/lib/trust-badge.ts`
- `apps/web-overlay/src/lib/visual-style.ts`
- `apps/web-overlay/src/navsphere/content/navigation-default.json`
- `apps/web-overlay/src/navsphere/content/navigation.json`
- `apps/web-overlay/src/proxy.ts`
- `apps/web-overlay/src/styles/display-mode.css`
- `apps/web-overlay/src/styles/globals.css`
- `apps/web-overlay/src/styles/visual-styles.css`
- `apps/web-overlay/test/a11y-contrast.test.ts`
- `apps/web-overlay/test/ask-page.test.ts`
- `apps/web-overlay/test/brand-58q8-guard.test.ts`
- `apps/web-overlay/test/card-menu-polish-1224.test.ts`
- `apps/web-overlay/test/card-tiering-guard.test.ts`
- `apps/web-overlay/test/category-count-unification.test.ts`
- `apps/web-overlay/test/category-menu-dropdown.test.ts`
- `apps/web-overlay/test/category-section-link.test.ts`
- `apps/web-overlay/test/changelog-page.test.ts`
- `apps/web-overlay/test/character-status-consistency-1218.test.ts`
- `apps/web-overlay/test/content-json-strict.test.ts`
- `apps/web-overlay/test/csp-policy.test.ts`
- `apps/web-overlay/test/deadlink-domain-govern-1225.test.ts`
- `apps/web-overlay/test/detail-fullchain-1225.test.ts`
- `apps/web-overlay/test/detail-fusion-1224.test.ts`
- `apps/web-overlay/test/detail-soft200-1225.test.ts`
- `apps/web-overlay/test/detail-touch-targets-1225.test.ts`
- `apps/web-overlay/test/detail-trust2-1225.test.ts`
- `apps/web-overlay/test/dualstyle-audit-21.test.ts`
- `apps/web-overlay/test/favicon37-round2-1225.test.ts`
- `apps/web-overlay/test/fullscan-a8-visit-reporting.test.ts`
- `apps/web-overlay/test/fullscan-l-residuals.test.ts`
- `apps/web-overlay/test/header-layout-guard.test.ts`
- `apps/web-overlay/test/home-anonymous-cache.test.ts`
- `apps/web-overlay/test/home-cache-arch-1225.test.ts`
- `apps/web-overlay/test/home-card-img-alt.test.ts`
- `apps/web-overlay/test/home-discovery-window.test.ts`
- `apps/web-overlay/test/home-editorial-spotlight.test.ts`
- `apps/web-overlay/test/home-flight-shard.test.ts`
- `apps/web-overlay/test/home-perf-budget-1225.test.ts`
- `apps/web-overlay/test/home-quick-dock-default-tab.test.ts`
- `apps/web-overlay/test/home-subcategory-collapse.test.ts`
- `apps/web-overlay/test/home-ui-guard.test.ts`
- `apps/web-overlay/test/homepage-slim-1212.test.ts`
- `apps/web-overlay/test/hot-recompute-stamp.test.ts`
- `apps/web-overlay/test/hot-retry-keeps-stale.test.ts`
- `apps/web-overlay/test/hot-site-projection.test.ts`
- `apps/web-overlay/test/i18n-en-fullchain-1225.test.ts`
- `apps/web-overlay/test/keyboard-activation.test.ts`
- `apps/web-overlay/test/knn-detail-link-guard.test.ts`
- `apps/web-overlay/test/list-degrade.test.ts`
- `apps/web-overlay/test/marketplace-safety-40.test.ts`
- `apps/web-overlay/test/mobile-touch-targets.test.ts`
- `apps/web-overlay/test/mobile390-polish-1224.test.ts`
- `apps/web-overlay/test/navigation-card-thumbnail.test.ts`
- `apps/web-overlay/test/og-metadata.test.ts`
- `apps/web-overlay/test/opaque-code-sandbox-guard.test.ts`
- `apps/web-overlay/test/p0b-topbar-icons-capsule.test.ts`
- `apps/web-overlay/test/p3-13-search-result-row.test.ts`
- `apps/web-overlay/test/plugin-install-modal-selection.test.ts`
- `apps/web-overlay/test/plugin-install-ux.test.ts`
- `apps/web-overlay/test/plugin-market-board-batch2.test.ts`
- `apps/web-overlay/test/plugin-market-touch-footer.test.ts`
- `apps/web-overlay/test/region-priority-1225.test.ts`
- `apps/web-overlay/test/search-category-scope.test.ts`
- `apps/web-overlay/test/search-decision-1224.test.ts`
- `apps/web-overlay/test/search-page.test.ts`
- `apps/web-overlay/test/search-pagination-scope.test.ts`
- `apps/web-overlay/test/search-quality-28.test.ts`
- `apps/web-overlay/test/search-zero-engines-states.test.ts`
- `apps/web-overlay/test/search-zero-result-rescue.test.ts`
- `apps/web-overlay/test/seo-index-loop.test.ts`
- `apps/web-overlay/test/share-brand-og.test.ts`
- `apps/web-overlay/test/site-card-text.test.ts`
- `apps/web-overlay/test/site-card.test.ts`
- `apps/web-overlay/test/site-decision-kit.test.ts`
- `apps/web-overlay/test/site-detail-404.test.ts`
- `apps/web-overlay/test/site-favicon-dark-tile.test.ts`
- `apps/web-overlay/test/site-health.test.ts`
- `apps/web-overlay/test/site-slug-url.test.ts`
- `apps/web-overlay/test/site-sub-links.test.ts`
- `apps/web-overlay/test/sites-directory-filter.test.ts`
- `apps/web-overlay/test/ssrf-hub-proxy-guard.test.ts`
- `apps/web-overlay/test/trust-badge.test.ts`
- `apps/web-overlay/test/u155-diy-entry-guard.test.ts`
- `apps/web-overlay/test/visual-image-radius-1216.test.ts`
- `apps/web-overlay/test/visual-style.test.ts`
- `apps/web-overlay/test/zero-result-multi-engine.test.ts`
- `apps/web/next.config.js`
- `apps/web/src/app/api/search/route.ts`
- `apps/web/src/app/page.tsx`
- `apps/web/src/components/navigation-content.tsx`
- `apps/web/src/lib/github.ts`
- `apps/web/src/lib/storage-adapter.ts`
- `apps/web/test/home-flight-shard.test.ts`
- `docker/entrypoint-web-standalone.sh`
- `docs/design/changelog-ui-spec-2026-12-14.md`
- `docs/design/changelog-version-visual-spec-2026-12-14.md`
- `e2e/diy-layout.spec.ts`
- `e2e/diy-phase1-upgrade.spec.ts`
- `e2e/diy-phase3-upgrade.spec.ts`
- `e2e/diy-workshop-acceptance.spec.ts`
- `e2e/home-brand-icons.spec.ts`
- `e2e/plugin-market-cat-widget.spec.ts`
- `e2e/plugin-market-star.spec.ts`
- `e2e/responsive-matrix.spec.ts`
- `packages/core/src/ecosystem-bigco.ts`
- `packages/core/src/ecosystem-google.ts`
- `packages/core/src/ecosystem.ts`
- `packages/core/src/index.ts`
- `packages/core/src/pricing-overrides.json`
- `packages/core/src/query-correction.ts`
- `packages/core/src/query-intent.ts`
- `packages/core/src/rest-responses/misc.ts`
- `packages/core/src/similar-sites-helpers.ts`
- `packages/core/src/site-locale-rank.ts`
- `packages/core/src/types.ts`
- `packages/core/test/query-correction.test.ts`
- `packages/core/test/query-intent.test.ts`
- `packages/core/test/site-locale-rank.test.ts`
- `packages/store/migration-source-manifest.json`
- `packages/store/src/driver-types.ts`
- `packages/store/src/driver.ts`
- `packages/store/src/migrate.ts`
- `packages/store/src/migrations/normalize-site-created-at.ts`
- `packages/store/src/repository-search-events.ts`
- `packages/store/src/repository.ts`
- `packages/store/src/repository/plugin-types.ts`
- `packages/store/src/repository/plugins.ts`
- `packages/store/src/repository/site-radar-similar.ts`
- `packages/store/src/repository/sites.ts`
- `packages/store/src/schema-better-auth-table.ts`
- `packages/store/src/schema.ts`
- `packages/store/src/search-region-tags.ts`
- `packages/store/src/search-types.ts`
- `packages/store/src/search.ts`
- `packages/store/test/ddl-parity.test.ts`
- `packages/store/test/region-priority.test.ts`
- `packages/store/test/region-tags-1225.test.ts`
- `scripts/check-generated-not-in-pr.mjs`
- `scripts/check-generated-not-in-pr.test.ts`
- `scripts/check-home-perf-budget.mjs`
- `scripts/check-home-perf-budget.test.ts`
- `scripts/check-isr-routes.mjs`
- `scripts/check-rate-limit-exemption.mjs`
- `scripts/core-mirrors.json`
- `scripts/deploy-accept-resilience-1225.test.mjs`
- `scripts/deploy-accept-verdict.mjs`
- `scripts/deploy-accept-wire.test.mjs`
- `scripts/deploy-atomic-readiness.test.mjs`
- `scripts/deploy-atomic-rollback-env.test.mjs`
- `scripts/deploy-rootfix.test.mjs`
- `scripts/deploy-rootfix2.test.mjs`
- `scripts/e2e-prod-server.mjs`
- `scripts/gates.json`
- `scripts/gen-docs-index.mjs`
- `scripts/gen-docs-metrics.mjs`
- `scripts/home-perf-budget.json`
- `scripts/icon-coverage-baseline.json`
- `scripts/install-git-hooks.mjs`
- `scripts/lib/rate-limit-check.mjs`
- `scripts/no-raw-palette-baseline.json`
- `scripts/ops/deploy-atomic.sh`
- `scripts/precommit-b2-unlock.test.ts`
- `scripts/precommit-select.test.ts`

## 附录：仅因 `main` 推进（`383637347..ca479c871`）出现的差额文件（14 个）

这些文件并非 `b9671f27a` 新增，而是 `main` 合并 `#1664/#1665` 与 B2 生成物后相对 `383637347` 产生，拆分分支直接基于 `ca479c871` 继承，无需重复携带：

- `apps/web-overlay/src/app/sitemap.xml/route.ts`
- `apps/web-overlay/src/app/sitemap/[shard]/route.ts`
- `apps/web-overlay/src/components/html-lang-sync.tsx`
- `apps/web-overlay/src/lib/html-lang-prepaint.ts`
- `apps/web-overlay/test/sitemap-en-rootfix-1225.test.ts`
- `docs/CODEBASE_FILE_INDEX.md`
- `docs/docs-index.json`
- `docs/metrics.json`
- `e2e/helpers.ts`
- `packages/store/src/migrations/site-slugs.ts`
- `packages/store/src/repository/dialect.ts`
- `packages/store/src/repository/tags.ts`
- `packages/store/test/site-slug.test.ts`
- `packages/store/test/site-updated-at-iso.test.ts`
