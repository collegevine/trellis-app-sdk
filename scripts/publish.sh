#!/usr/bin/env bash
# Publishes this package to the Apps registry and moves its `latest` tag. CI
# runs it on every push to main, with AWS credentials for the registry's publish
# role.
#
# Major and minor version from package.json, and patch is the number of commits
# in main, so each push to main publishes a higher version.
set -euo pipefail

aws codeartifact login --tool npm --namespace collegevine \
  --domain trellis-apps --domain-owner 933636687286 --repository apps-facing-packages

name=$(node -p 'require("./package.json").name')
version=$(node -p 'require("./package.json").version.split(".").slice(0, 2).join(".")').$(git rev-list --count HEAD)

# Run `npm view` to get the current published version of the package, and bail
# if it turns out to be later than the one we're trying to publish.
npm_view_errors=$(mktemp)
if latest_in_registry=$(npm view "$name" version 2> "$npm_view_errors"); then
  max=$(echo "$latest_in_registry\n$version" | sort -V | tail -n 1)
  if [ "$max" = "$latest_in_registry" ]; then
    echo "Can't publish $version: the registry already has $name $latest_in_registry."
    exit 0
  fi
elif ! grep -q E404 "$npm_view_errors"; then
  # `npm view` failed, but not because of 404 => bail.
  cat "$npm_view_errors" >&2
  exit 1
fi

npm version "$version" --no-git-tag-version
npm publish
