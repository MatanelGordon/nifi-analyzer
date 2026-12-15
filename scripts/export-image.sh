#!/bin/sh
# Builds the image and saves it as one file, to carry to a network without internet.
#
#   scripts/export-image.sh              for ordinary (Intel/AMD) servers
#   scripts/export-image.sh linux/arm64  for ARM servers
#
# On the other side:  docker load -i nifi-analyzer-<version>-amd64.tar.gz
set -eu
cd "$(dirname "$0")/.."

platform="${1:-linux/amd64}"
version="$(sed -n 's/^[[:space:]]*"version": "\(.*\)",/\1/p' package.json | head -n 1)"
file="nifi-analyzer-${version}-${platform#*/}.tar.gz"

docker build --platform "$platform" -t "nifi-analyzer:${version}" -t nifi-analyzer:latest .
docker save "nifi-analyzer:${version}" nifi-analyzer:latest | gzip > "$file"
echo "Saved $file ($(du -h "$file" | cut -f1 | tr -d ' '))"
echo "Copy it over, then run: docker load -i $file"
