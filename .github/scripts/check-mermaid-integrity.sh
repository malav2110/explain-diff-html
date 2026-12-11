#!/bin/sh
# Checks that every page's Mermaid Subresource Integrity hash matches the file
# its pinned jsDelivr URL serves. The validate-samples workflow runs this on
# each pull request into main.
#
# The template and the generated sample pages each carry the loader inline:
#
#   s.src =
#     "https://cdn.jsdelivr.net/npm/mermaid@x.y.z/dist/mermaid.min.js";
#   s.integrity =
#     "sha384-...";
#
# Pages may pin different versions, so every page is checked against its own
# URL. A download failure is reported as a download failure, not a mismatch.
#
# Usage: sh .github/scripts/check-mermaid-integrity.sh
#
# Exits 0 when every Mermaid hash matches, 1 when one does not match or cannot
# be downloaded, and 1 when no Mermaid URL is found at all.

root=$(cd "$(dirname "$0")/../.." && pwd)
template="$root/skills/explain-diff-html/html-template.html"
tmp=$(mktemp -d) || exit 1
trap 'rm -rf "$tmp"' 0
trap 'exit 1' 2 15

status=0
count=0

check_page() {
  page=$1
  required=$2
  name=${page#"$root"/}
  if [ ! -f "$page" ]; then
    echo "::error file=$name::file is missing"
    status=1
    return 0
  fi
  text=$(tr '\n' ' ' < "$page")
  url=$(printf '%s\n' "$text" \
    | grep -oE 'https://cdn\.jsdelivr\.net/npm/mermaid@[0-9.]+/dist/mermaid\.min\.js' \
    | head -n 1)
  if [ -z "$url" ]; then
    if [ "$required" = required ]; then
      # A template that no longer matches this pattern would leave every
      # generated page unchecked, so this is an error, not a skip.
      echo "::error file=$name::no Mermaid jsDelivr URL found in the template"
      status=1
    fi
    # Samples are not gated on the loader: a page without the URL is skipped
    # quietly, unlike the template above.
    return 0
  fi
  # Take the hash from the window that starts at the URL this page matched, so
  # one loader's URL cannot be paired with another loader's hash.
  near=$(printf '%s\n' "$text" \
    | grep -oE "$url.{0,200}" | head -n 1)
  integrity=$(printf '%s\n' "$near" \
    | grep -oE 'sha384-[A-Za-z0-9+/=]+' | head -n 1)
  if [ -z "$integrity" ]; then
    echo "::error file=$name::Mermaid URL has no sha384 integrity value"
    status=1
    return 0
  fi
  count=$((count + 1))

  cached="$tmp/$(printf '%s' "$url" | sed 's/[^A-Za-z0-9]/_/g')"
  if [ ! -f "$cached" ]; then
    if ! curl -sSfL --max-time 60 "$url" -o "$cached"; then
      echo "::error file=$name::could not download $url (not a hash mismatch)"
      status=1
      rm -f "$cached"
      return 0
    fi
  fi

  actual=$(openssl dgst -sha384 -binary "$cached" | openssl base64 -A)
  expected=${integrity#sha384-}
  if [ "$actual" != "$expected" ]; then
    echo "::error file=$name::Mermaid integrity mismatch for $url (expected sha384-$expected, got sha384-$actual)"
    status=1
  fi
}

check_page "$template" required
while IFS= read -r page; do
  [ -n "$page" ] || continue
  check_page "$page"
done <<EOF
$(find "$root/samples" -name '*.html' | sort)
EOF

if [ "$count" -eq 0 ]; then
  echo "::error::no Mermaid CDN URL found in the template or samples"
  exit 1
fi
echo "Checked $count Mermaid integrity hashes."
exit $status
