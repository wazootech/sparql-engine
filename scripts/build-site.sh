#!/usr/bin/env bash
# Builds the site into site/: the Jekyll code wiki (docs/) served from the root
# path, plus the SPARQL playground at /playground/.
#
# This is the Cloudflare Workers Builds build command (`bash
# scripts/build-site.sh`; see wrangler.jsonc), and CI's `site` job runs it on
# every pull request.
#
# Uses `jekyll` from PATH when there is one. Otherwise it installs the pinned
# github-pages gem, which carries the same Jekyll and plugins GitHub Pages
# used, into .gems/ (no root needed). Needs Bun and Ruby (.ruby-version).
set -euo pipefail

GITHUB_PAGES_VERSION="233"

cd "$(dirname "$0")/.."

bun install --frozen-lockfile --ignore-scripts
# Rebuild the vendored bundle from the pinned engine version so the deployed
# playground always matches playground/bundle-entry.ts.
bun run bundle

if ! command -v jekyll >/dev/null 2>&1; then
  export GEM_HOME="$PWD/.gems"
  export PATH="$GEM_HOME/bin:$PATH"
  gem install github-pages -v "$GITHUB_PAGES_VERSION" --no-document
fi

rm -rf site
jekyll build --config docs/_config.yml,.github/pages-jekyll.yml \
  --source docs --destination site --baseurl ""

mkdir -p site/playground
cp playground/index.html playground/app.js site/playground/
cp -r playground/datasets playground/fonts site/playground/
echo "built site/"
