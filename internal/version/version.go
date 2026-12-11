// Package version holds the panel version.
//
// This file is THE single version source: the panel (/health, /api/settings),
// the node agent handshake, the `ovmanager` CLI and the release workflows all
// read it. install.sh carries a guarded copy (VERSION, must match this const)
// because it runs before any Go toolchain exists; `make version` regenerates
// web/package.json and the README version badge from here before every web
// build.
package version

// Version is the OVManager release version.
var Version = "2.1.09"
