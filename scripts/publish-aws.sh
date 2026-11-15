#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
deploy_region="${AWS_REGION:-us-east-1}"
stack_name="${STACK_NAME:-ielts-map-static}"
site_url="${SITE_URL:-https://ielts.zhengqiu.net}"
export_dir="${SITE_EXPORT_DIR:-${project_root}/apps/web/out}"

# Validate before any writes: an empty/missing export must never delete the site.
node "${project_root}/scripts/verify-site-deployment.mjs" "$export_dir"

bucket_name="$(aws cloudformation describe-stacks \
  --region "$deploy_region" --stack-name "$stack_name" \
  --query "Stacks[0].Outputs[?OutputKey=='BucketName'].OutputValue" --output text)"
distribution_id="$(aws cloudformation describe-stacks \
  --region "$deploy_region" --stack-name "$stack_name" \
  --query "Stacks[0].Outputs[?OutputKey=='DistributionId'].OutputValue" --output text)"
if [[ -z "$bucket_name" || "$bucket_name" == "None" || -z "$distribution_id" || "$distribution_id" == "None" ]]; then
  echo "Site bucket or CloudFront distribution is missing; refusing to publish." >&2
  exit 1
fi

# Keep old hashed assets usable by browsers with an older cached page while
# replacing pages. The page/feed sync deletes obsolete centre routes.
echo "Uploading immutable build assets..."
aws s3 sync "$export_dir/_next/static" "s3://${bucket_name}/_next/static" \
  --only-show-errors --cache-control "public,max-age=31536000,immutable"
echo "Uploading pages and the centre feed..."
aws s3 sync "$export_dir" "s3://${bucket_name}" \
  --delete --exclude "_next/static/*" \
  --only-show-errors --cache-control "public,max-age=300"

echo "Refreshing CloudFront..."
invalidation_id="$(aws cloudfront create-invalidation \
  --distribution-id "$distribution_id" --paths "/*" \
  --query 'Invalidation.Id' --output text)"
aws cloudfront wait invalidation-completed \
  --distribution-id "$distribution_id" --id "$invalidation_id"

# The public feed is served by Lambda with a short base-data cache. Verify
# that it has caught up too, rather than reporting only a successful upload.
node "${project_root}/scripts/verify-site-deployment.mjs" "$export_dir" "$site_url"
echo "Published: ${site_url}"
