#!/usr/bin/env bash
set -euo pipefail

# Installs native build dependencies for compiling and bundling the Tauri v2
# desktop app on Ubuntu (22.04 / 24.04) and Debian-based Linux distributions.
sudo apt-get update
sudo apt-get install -y \
  build-essential \
  curl \
  file \
  libayatana-appindicator3-dev \
  libgtk-3-dev \
  librsvg2-dev \
  libssl-dev \
  libwebkit2gtk-4.1-dev \
  libxdo-dev \
  patchelf \
  pkg-config

echo "Ubuntu desktop build dependencies installed."
