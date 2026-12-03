// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

package panel

import (
	"strings"
	"testing"
)

func TestNormalizeMutedIPs(t *testing.T) {
	tests := []struct {
		name    string
		raw     string
		want    string
		wantErr bool
	}{
		{name: "empty clears", raw: "", want: ""},
		{name: "dedupes and keeps order", raw: `["1.2.3.4","1.2.3.4","[2001:db8::1]"]`, want: `["1.2.3.4","[2001:db8::1]"]`},
		{name: "invalid json", raw: `1.2.3.4`, wantErr: true},
		{name: "invalid ip", raw: `["not-an-ip"]`, wantErr: true},
		{name: "too many entries", raw: `["1.1.1.1"]`, wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if tt.name == "too many entries" {
				tt.raw = "[" + strings.Repeat(`"1.1.1.1",`, maxMutedIPs) + `"1.1.1.1"]`
			}
			got, err := normalizeMutedIPs(tt.raw)
			if tt.wantErr {
				if err == nil {
					t.Fatalf("expected error, got %q", got)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got != tt.want {
				t.Fatalf("got %q, want %q", got, tt.want)
			}
		})
	}
}
