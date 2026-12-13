#!/usr/bin/env bash
# Builds the site into site/: the Jekyll code wiki (docs/) served from the root
# path, plus the SPARQL playground at /playground/.
#
# This is the Cloudflare Workers Builds build command (`bash
# scripts/build-site.sh`; see wrangler.jsonc), and CI's `site` job runs it on
# every pull request.
#
# Installs the pinned github-pages gem, which carries the same Jekyll and
# plugins GitHub Pages used, into .gems/ (no root needed) unless it is already
# there. Needs Bun and Ruby (.ruby-version).
set -euo pipefail

GITHUB_PAGES_VERSION="233"

cd "$(dirname "$0")/.."

bun install --frozen-lockfile --ignore-scripts
# Rebuild the vendored bundle from the pinned engine version so the deployed
# playground always matches playground/bundle-entry.ts.
bun run bundle

# Use only the gems in .gems/. A Jekyll already on PATH lacks the plugins
# docs/_config.yml loads: the Workers Builds image ships Jekyll 4.4 without
# jekyll-readme-index.
export GEM_HOME="$PWD/.gems"
export GEM_PATH="$GEM_HOME"
export PATH="$GEM_HOME/bin:$PATH"
if ! gem list --installed github-pages --version "$GITHUB_PAGES_VERSION" >/dev/null 2>&1; then
  gem install github-pages -v "$GITHUB_PAGES_VERSION" --no-document
fi

rm -rf site
jekyll build --config docs/_config.yml,.github/pages-jekyll.yml \
  --source docs --destination site --baseurl ""

mkdir -p site/playground
cp playground/index.html playground/app.js site/playground/
cp -r playground/datasets playground/fonts site/playground/
echo "built site/"
