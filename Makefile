# Copyright (c) 2026 anonysec
# SPDX-License-Identifier: MIT

# Pinned to the versions CI uses; bump both together.
STATICCHECK_VERSION := 2026.2.2
DEADCODE_VERSION := v0.52.0

.PHONY: setup build test lint verify clean version check-version check-contract contract

setup:
	go mod download
	go install honnef.co/go/tools/cmd/staticcheck@$(STATICCHECK_VERSION)
	go install golang.org/x/tools/cmd/deadcode@$(DEADCODE_VERSION)
	cd web && npm ci

# Single version source: internal/version/version.go. Regenerates the SPA's
# build-time constant (web/src/version.ts), package.json, and README pins so
# the binary, the installer tag, the badge and the frontend never drift.
version:
	@v=$$(grep -m1 'var Version' internal/version/version.go | cut -d'"' -f2); \
	sed -i -E "s/^  \"version\": \".*\"/  \"version\": \"$$v\"/" web/package.json; \
	sed -i -E "s|badge/version-[0-9.]*-blue|badge/version-$$v-blue|" README.md; \
	sed -i -E "s|anonysec/OVManager/v[0-9.]+/install.sh|anonysec/OVManager/v$$v/install.sh|" README.md; \
	sed -i -E "s|\(v[0-9.]+, matching the binary's version constant\)|\(v$$v, matching the binary's version constant\)|" README.md; \
	echo "version -> $$v"

# The contract table in internal/node/contract.go is the single source of
# truth; internal/node/contract.json is derived from it and published as a
# release asset. Regenerate and verify it.
contract:
	go run ./cmd/gen_contract

check-contract:
	go run ./cmd/gen_contract --check

check-version:
	@v=$$(grep -m1 'var Version' internal/version/version.go | cut -d'"' -f2); \
	bv=$$(printf "%s" "$$v" | sed "s/-/--/g"); \
	grep -q "badge/version-$$bv-blue" README.md || { echo "README badge mismatch with version.go ($$v)"; exit 1; }; \
	grep -q "\"version\": \"$$v\"" web/package.json || { echo "web/package.json mismatch with version.go ($$v); run make version"; exit 1; }; \
	grep -q "anonysec/OVManager/main/install.sh" README.md || { echo "README install pin (main) missing"; exit 1; }; \
	echo "version parity OK: $$v"

# One binary = the panel (bare invocation) + the `ovmanager` operator CLI. The SPA is
# embedded (internal/webfs/dist), so the build stages web/dist into the package
# before compiling. web/dist is built only when absent — CI hands it over as an
# artifact, so the Go job never needs npm. Keep .gitkeep in the staged embed
# directory so go vet works from a source-only checkout and `make build` is safe.
build:
	@if [ ! -f web/dist/index.html ]; then \
		echo "web/dist missing — building SPA"; \
		$(MAKE) -s version; \
		cd web && npm ci && npm run build; \
	fi
	@mkdir -p internal/webfs/dist
	@find internal/webfs/dist -mindepth 1 ! -name .gitkeep -delete
	@cp -a web/dist/. internal/webfs/dist/
	@mkdir -p internal/webfs/templates && cp -a web/templates/subscription.js internal/webfs/templates/subscription.js
	go build -o ovmanager ./cmd

# The full Go suite. tests holds the cross-implementation parity tests, so
# this is the gate that used to be `pytest tests/ -n auto`.
# Run against a throwaway DataDir: several panel paths fall back to the
# installed data directory, and audit.Path caches that choice per process.
# Running the suite on a live host must never append to its audit trail.
test:
	@tmp=$$(mktemp -d /tmp/ovmanager-test.XXXXXX) && trap 'rm -rf "$$tmp"' EXIT && \
	DataDir="$$tmp" OVMANAGER_AUDIT_PATH="$$tmp/audit.jsonl" go test ./...

# gofmt + go vet + staticcheck + deadcode (non-empty deadcode output fails).
lint:
	go vet ./...
	@test -z "$$(gofmt -l .)" || { gofmt -l .; exit 1; }
	staticcheck ./...
	@out=$$(deadcode ./... 2>&1); st=$$?; if [ $$st -ne 0 ] || [ -n "$$out" ]; then echo "$$out"; exit 1; fi

# Read-only: run `make version` yourself after bumping the version.
verify: check-version lint check-contract test
	cd web && npm run verify

clean:
	rm -f ovmanager
	rm -rf web/dist
	find internal/webfs/dist -mindepth 1 ! -name .gitkeep -delete
