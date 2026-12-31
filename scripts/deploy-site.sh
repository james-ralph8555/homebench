#!/usr/bin/env bash
# Uploads the build in out/ and checks what the site then serves. The workflow deploy.yml runs this.
# Usage: scripts/deploy-site.sh <bucket> <CloudFront distribution>, with access to AWS

set -euo pipefail
cd "$(dirname "$0")/.."
bucket=$1
distribution=$2

if ! grep -qE '<meta name="version" content="[0-9a-f]{40}"' out/index.html; then
  echo 'The build in out/ is not exactly a commit, so nobody could compare it with GitHub.' >&2
  exit 1
fi

# These have a version or a hash in their address, so the same name and size means the same file.
# Files of earlier versions stay: windows that are still open load them when needed.
forever='public, max-age=31536000, immutable'
aws s3 sync out/_next/static "s3://$bucket/_next/static" --size-only --no-progress --cache-control "$forever"

# CloudFront compresses files of up to 10 MB, and the engine has more than 30.
# At that size, browsers may not even cache it.
compressed=$(mktemp -d)
trap 'rm -rf "$compressed"' EXIT
node scripts/compress.js out/duckdb "$compressed"
aws s3 sync "$compressed" "s3://$bucket/duckdb" --size-only --no-progress --cache-control "$forever" --content-encoding br

# Last, because the new page must not ask for files that are not there yet
aws s3 cp out "s3://$bucket" --recursive --no-progress --exclude '_next/static/*' --exclude 'duckdb/*' \
  --cache-control 'public, max-age=0, must-revalidate'
invalidation=$(aws cloudfront create-invalidation --distribution-id "$distribution" --paths '/*' --query Invalidation.Id --output text)
aws cloudfront wait invalidation-completed --distribution-id "$distribution" --id "$invalidation"

node scripts/verify-site.js
