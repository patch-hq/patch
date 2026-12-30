#!/bin/bash

if hash update-desktop-database 2>/dev/null; then
    update-desktop-database /usr/share/applications || true
fi
