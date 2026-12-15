#!/bin/sh
# Install a versioned mcp-task release into a user-owned directory.
set -eu

install_mcp_task() {
    version=${MCP_TASK_VERSION:-v0.2.0}
    dest=${MCP_TASK_INSTALL_DIR:-"$HOME/.local/bin"}
    case "$version" in
        v[0-9]*)
            case "$version" in *[!v0-9.]*) echo "Invalid release version" >&2; exit 1 ;; esac ;;
        *) echo "Expected a release tag such as v0.2.0" >&2; exit 1 ;;
    esac

    case "$(uname -s)" in
        Linux) os=linux ;;
        Darwin) os=darwin ;;
        *) echo "Use the executable for your platform from GitHub Releases." >&2; exit 1 ;;
    esac
    case "$(uname -m)" in
        x86_64|amd64) arch=x64 ;;
        arm64|aarch64) arch=arm64 ;;
        *) echo "Unsupported architecture" >&2; exit 1 ;;
    esac
    if command -v sha256sum >/dev/null 2>&1; then
        checksum() { sha256sum "$1"; }
    elif command -v shasum >/dev/null 2>&1; then
        checksum() { shasum -a 256 "$1"; }
    else
        echo "Install sha256sum or shasum first." >&2
        exit 1
    fi

    mkdir -p "$dest"
    target="$dest/mcp-task"
    if [ -d "$target" ] || [ -L "$target" ]; then
        echo "Choose another MCP_TASK_INSTALL_DIR. $target is a directory or symlink." >&2
        exit 1
    fi
    if [ -e "$target" ] && [ "${MCP_TASK_FORCE:-0}" != 1 ]; then
        echo "$target already exists. Choose another MCP_TASK_INSTALL_DIR or set MCP_TASK_FORCE=1 to replace it." >&2
        exit 1
    fi

    work=$(mktemp -d "$dest/.mcp-task.XXXXXXXX")
    trap 'rm -rf "$work"' EXIT
    trap 'exit 1' HUP INT TERM
    base="https://github.com/Palguna1121/mcp-task/releases/download/$version"
    asset="mcp-task-$os-$arch.gz"
    echo "Downloading $asset ($version)"
    curl -fsSL --retry 3 "$base/SHA256SUMS" -o "$work/SHA256SUMS"
    curl -fsSL --retry 3 "$base/$asset" -o "$work/$asset"
    expected=$(awk -v name="$asset" '$2 == name {print $1}' "$work/SHA256SUMS")
    actual=$(checksum "$work/$asset")
    if [ -z "$expected" ] || [ "${actual%% *}" != "$expected" ]; then
        echo "SHA256 verification failed for $asset" >&2
        exit 1
    fi
    gzip -dc "$work/$asset" > "$work/mcp-task"
    chmod 755 "$work/mcp-task"
    if [ "v$("$work/mcp-task" --version)" != "$version" ]; then
        echo "Unexpected executable version" >&2
        exit 1
    fi
    mv -f "$work/mcp-task" "$target"
    echo "Installed $target ($version)"
    case ":$PATH:" in
        *":$dest:"*) ;;
        *) echo "Add $dest to your PATH." ;;
    esac
    echo "Try: mcp-task init"
}

install_mcp_task
