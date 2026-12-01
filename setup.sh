#!/usr/bin/env bash
set -euo pipefail
export NODE_USE_SYSTEM_CA=1

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
minimum_node_major=22
minimum_node_minor=19

version_is_supported() {
  local version="${1#v}"
  local major minor patch
  IFS=. read -r major minor patch <<< "$version"
  [[ "${major:-0}" =~ ^[0-9]+$ && "${minor:-0}" =~ ^[0-9]+$ ]] || return 1
  (( major > minimum_node_major || (major == minimum_node_major && minor >= minimum_node_minor) ))
}

node_path="$(command -v node || true)"
node_version=""
if [[ -n "$node_path" ]]; then node_version="$("$node_path" --version 2>/dev/null || true)"; fi

if [[ -z "$node_version" ]] || ! version_is_supported "$node_version"; then
  os="$(uname -s)"
  arch="$(uname -m)"
  case "$os:$arch" in
    Linux:x86_64) platform="linux-x64" ;;
    Linux:aarch64|Linux:arm64) platform="linux-arm64" ;;
    Linux:armv7l) platform="linux-armv7l" ;;
    Darwin:x86_64) platform="darwin-x64" ;;
    Darwin:arm64) platform="darwin-arm64" ;;
    *) echo "Automatic Node.js setup does not support $os/$arch. Install Node.js 22.19 or newer manually." >&2; exit 1 ;;
  esac

  if command -v curl >/dev/null 2>&1; then
    fetch() { curl -fsSL "$1" -o "$2"; }
  elif command -v wget >/dev/null 2>&1; then
    fetch() { wget -q "$1" -O "$2"; }
  else
    echo 'Install curl or wget, then rerun setup.sh.' >&2
    exit 1
  fi

  mkdir -p "$repo_root/.runtime"
  index_file="$repo_root/.runtime/node-index.json"
  fetch 'https://nodejs.org/dist/index.json' "$index_file"
  version="$(sed -n '/"version"[[:space:]]*:[[:space:]]*"v22\.[0-9][0-9]*\.[0-9][0-9]*"/ { s/.*"version"[[:space:]]*:[[:space:]]*"\(v22\.[0-9][0-9]*\.[0-9][0-9]*\)".*/\1/p; q; }' "$index_file")"
  if [[ -z "$version" ]]; then echo 'Could not find a Node.js 22 release at nodejs.org.' >&2; exit 1; fi

  archive="node-${version}-${platform}.tar.xz"
  download_dir="$repo_root/.runtime/downloads"
  mkdir -p "$download_dir"
  fetch "https://nodejs.org/dist/${version}/${archive}" "$download_dir/$archive"
  fetch "https://nodejs.org/dist/${version}/SHASUMS256.txt" "$download_dir/SHASUMS256.txt"
  expected="$(awk -v file="$archive" '$2 == file {print $1}' "$download_dir/SHASUMS256.txt")"
  if [[ -z "$expected" ]]; then echo "No official checksum was listed for $archive." >&2; exit 1; fi
  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$download_dir/$archive" | awk '{print $1}')"
  else
    actual="$(shasum -a 256 "$download_dir/$archive" | awk '{print $1}')"
  fi
  if [[ "$actual" != "$expected" ]]; then echo "Node.js archive checksum verification failed for $archive." >&2; exit 1; fi

  tar -xJf "$download_dir/$archive" -C "$repo_root/.runtime"
  runtime_bin="$repo_root/.runtime/node-${version}-${platform}/bin"
  node_path="$runtime_bin/node"
  node_version="$("$node_path" --version)"
  if ! version_is_supported "$node_version"; then echo "Downloaded unsupported Node.js version $node_version." >&2; exit 1; fi
  echo "Using Node.js $node_version from .runtime."
  if [[ "${FRAMEFORGE_SKIP_VOICE_SETUP:-0}" == "1" ]]; then echo 'Voice model setup will be skipped.'; fi
  PATH="$runtime_bin:$PATH" "$runtime_bin/node" "$runtime_bin/npm" ci
else
  echo "Using installed Node.js $node_version."
  if [[ "${FRAMEFORGE_SKIP_VOICE_SETUP:-0}" == "1" ]]; then echo 'Voice model setup will be skipped.'; fi
  if ! command -v npm >/dev/null 2>&1; then echo 'npm was not found. Repair the Node.js installation and rerun setup.sh.' >&2; exit 1; fi
  cd "$repo_root"
  npm ci
fi
