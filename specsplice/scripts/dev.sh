#!/usr/bin/env bash
set -euo pipefail
SPECSPLICE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$SPECSPLICE_ROOT"
SPECSPLICE_NODE_VERSION="$(cat .nvmrc)"
if [[ "$(node --version)" != "v$SPECSPLICE_NODE_VERSION" ]]; then
	echo "Select Node $SPECSPLICE_NODE_VERSION from .nvmrc before starting Specsplice." >&2
	exit 1
fi

specsplice_build_dir() {
	local current="$SPECSPLICE_ROOT/.build/specsplice-$1"
	if [[ ! -e "$current" ]]; then
		local previous
		for previous in "$SPECSPLICE_ROOT/.build/ordito-$1" "$SPECSPLICE_ROOT/.build/ade-$1"; do
			if [[ -d "$previous" ]]; then
				printf '%s\n' "$previous"
				return
			fi
		done
	fi
	printf '%s\n' "$current"
}

export SPECSPLICE_NODE_EXECUTABLE="${SPECSPLICE_NODE_EXECUTABLE:-${ORDITO_NODE_EXECUTABLE:-$(node -p 'process.execPath')}}"
export VSCODE_PORTABLE="$(specsplice_build_dir portable)"
mkdir -p "$VSCODE_PORTABLE"
exec ./scripts/code.sh --user-data-dir="$(specsplice_build_dir profile)" --extensions-dir="$(specsplice_build_dir extensions)" --shared-data-dir="$(specsplice_build_dir shared)" "$@"
