// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

package telemetry

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/anonysec/OVManager/internal/db"
)

func newBotDB(t *testing.T) *sql.DB {
	t.Helper()
	conn, err := db.Open(filepath.Join(t.TempDir(), "bot.db"))
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	_, err = conn.Exec(`
CREATE TABLE Setting (id INTEGER PRIMARY KEY, bot_token VARCHAR, bot_enabled BOOLEAN, owner_telegram_id INTEGER, telegram_last_update_id BIGINT DEFAULT 0,
  subscription_url_prefix VARCHAR, subscription_path VARCHAR DEFAULT 'sub', panel_domain VARCHAR, backup_last_success_day VARCHAR, urlpath VARCHAR DEFAULT 'dashboard', auto_backup_enabled BOOLEAN DEFAULT 1, auto_backup_time VARCHAR DEFAULT '03:30', telegram_backup_enabled BOOLEAN DEFAULT 0);
CREATE TABLE User (id INTEGER PRIMARY KEY, uuid VARCHAR, sub_token VARCHAR DEFAULT '', name VARCHAR, total BIGINT, used BIGINT, last_node_usage BIGINT DEFAULT 0, node_usage VARCHAR DEFAULT '{}', expiry_date VARCHAR, is_active BOOLEAN DEFAULT 1, max_logins INTEGER DEFAULT 1, telegram_chat_id INTEGER, activation_token_hash VARCHAR(64), activation_token_expires_at REAL);
CREATE TABLE Node (id INTEGER PRIMARY KEY, name VARCHAR, address VARCHAR, tunnel_address VARCHAR DEFAULT '', protocol VARCHAR DEFAULT 'tcp', ovpn_port INTEGER DEFAULT 1194, port INTEGER DEFAULT 2083, key VARCHAR DEFAULT '', status BOOLEAN DEFAULT 1, server_ca VARCHAR, country_code VARCHAR, latitude REAL, longitude REAL, extra_ports VARCHAR DEFAULT '', settings TEXT DEFAULT '{}');
CREATE TABLE audit_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL, actor VARCHAR, action VARCHAR, target VARCHAR, detail VARCHAR);
CREATE TABLE TelegramAdmin (chat_id INTEGER PRIMARY KEY, label VARCHAR DEFAULT '', added_at REAL DEFAULT 0);
CREATE TABLE UserExpiryAlert (user_id INTEGER NOT NULL, step INTEGER NOT NULL, expires_on TEXT NOT NULL, sent_at REAL NOT NULL, PRIMARY KEY(user_id, step, expires_on));
	`)
	if err != nil {
		t.Fatalf("schema: %v", err)
	}
	_, _ = conn.Exec(`INSERT INTO Setting (id, bot_token, bot_enabled, owner_telegram_id, subscription_url_prefix, subscription_path, backup_last_success_day) VALUES (1, 'tok', 1, 999, 'https://sub.example.com/', 'sub', '2026-12-05')`)
	_, _ = conn.Exec(`INSERT INTO User (id, uuid, sub_token, name, total, used, expiry_date, is_active, max_logins) VALUES (1, 'u-aaa', 'tok-aaa', 'alice', 1073741824, 0, '2030-01-01', 1, 3)`)
	return conn
}

type stubTelegram struct {
	srv       *httptest.Server
	sent      []map[string]any
	edited    []map[string]any
	inline    []map[string]any
	callbacks []map[string]any
	updates   []tgUpdate
}

func startStub(t *testing.T, updates []tgUpdate) *stubTelegram {
	t.Helper()
	st := &stubTelegram{updates: updates}
	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if strings.HasSuffix(r.URL.Path, "/getMe") {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true,"result":{"username":"testbot"}}`))
			return
		}
		if strings.HasSuffix(r.URL.Path, "/sendMessage") {
			st.sent = append(st.sent, body)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}
		if strings.HasSuffix(r.URL.Path, "/answerInlineQuery") {
			st.inline = append(st.inline, body)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}
		if strings.HasSuffix(r.URL.Path, "/answerCallbackQuery") {
			st.callbacks = append(st.callbacks, body)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}
		if strings.HasSuffix(r.URL.Path, "/editMessageText") {
			st.edited = append(st.edited, body)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}
		if strings.HasSuffix(r.URL.Path, "/getUpdates") {
			w.Header().Set("Content-Type", "application/json")
			ups := st.updates
			st.updates = nil
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "result": ups})
			return
		}
		w.WriteHeader(404)
	})
	st.srv = httptest.NewServer(mux)
	t.Cleanup(st.srv.Close)
	old := telegramAPIBase
	telegramAPIBase = st.srv.URL
	t.Cleanup(func() { telegramAPIBase = old })
	return st
}

func (s *stubTelegram) texts() []string {
	var out []string
	for _, m := range s.sent {
		if t, ok := m["text"].(string); ok {
			out = append(out, t)
		}
	}
	return out
}

func TestBotActivationBinds(t *testing.T) {
	conn := newBotDB(t)
	_, _ = conn.Exec(`UPDATE User SET activation_token_hash = ?, activation_token_expires_at = NULL WHERE uuid = 'u-aaa'`,
		"e0e77a507412b120f6ede61f62295b1a7b2ff19d3dcc8f7253e51663470c888e")
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 42, "/start aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "private")
	if len(st.sent) != 1 {
		t.Fatalf("sent %d, want 1", len(st.sent))
	}
	if !strings.Contains(st.texts()[0], "Linked") || !strings.Contains(st.texts()[0], "alice") {
		t.Fatalf("reply = %q", st.texts()[0])
	}
	var chat int64
	_ = conn.QueryRow(`SELECT telegram_chat_id FROM User WHERE uuid='u-aaa'`).Scan(&chat)
	if chat != 42 {
		t.Fatalf("telegram_chat_id = %d, want 42", chat)
	}
}
func TestBotRebindNotifiesPreviousChat(t *testing.T) {
	conn := newBotDB(t)
	_, _ = conn.Exec(`UPDATE User SET telegram_chat_id=111 WHERE uuid='u-aaa'`)
	_, _ = conn.Exec(`UPDATE User SET activation_token_hash = ?, activation_token_expires_at = ? WHERE uuid = 'u-aaa'`,
		"4ca14526b2751b640d549ce7caf8ac39438592211a0ec370064d57666a682ad6", float64(time.Now().UnixNano())/1e9+3600)
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 222, "/start bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "private")
	found := false
	for _, m := range st.sent {
		if id, _ := m["chat_id"].(float64); int64(id) == 111 {
			found = true
			if txt, _ := m["text"].(string); !strings.Contains(txt, "re-linked") {
				t.Fatalf("rebind notice = %q", txt)
			}
		}
	}
	if !found {
		t.Fatalf("no rebind notice to previous chat 111; sent=%v", st.sent)
	}
	var chat int64
	_ = conn.QueryRow(`SELECT telegram_chat_id FROM User WHERE uuid='u-aaa'`).Scan(&chat)
	if chat != 222 {
		t.Fatalf("telegram_chat_id = %d, want 222", chat)
	}
}

func TestBotInvalidTokenRejected(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 42, "/start bogus", "private")
	if !strings.Contains(st.texts()[0], "invalid") && !strings.Contains(st.texts()[0], "activation link") {
		t.Fatalf("reply = %q", st.texts()[0])
	}
	var chat int
	_ = conn.QueryRow(`SELECT COUNT(*) FROM User WHERE telegram_chat_id=42`).Scan(&chat)
	if chat != 0 {
		t.Fatalf("chat bound for invalid token: %d", chat)
	}
}

func TestBotMeRequiresBinding(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 42, "/me", "private")
	if !strings.Contains(st.texts()[0], "Not linked") {
		t.Fatalf("reply = %q", st.texts()[0])
	}
}

func TestBotMeAfterBind(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	_, _ = conn.Exec(`UPDATE User SET telegram_chat_id=42 WHERE uuid='u-aaa'`)
	TgHandleTextWithType(conn, "tok", 999, 42, "/me", "private")
	if !strings.Contains(st.texts()[0], "alice") {
		t.Fatalf("status = %q", st.texts()[0])
	}
}

func TestBotStrangerLockout(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 777, "/extend u-aaa 30", "private")
	// strangers get the short menu, and no mutation happens
	var expiry string
	_ = conn.QueryRow(`SELECT expiry_date FROM User WHERE uuid='u-aaa'`).Scan(&expiry)
	if expiry != "2030-01-01" {
		t.Fatalf("expiry mutated by stranger: %s", expiry)
	}
	if len(st.sent) == 0 {
		t.Fatal("expected a reply for stranger")
	}
}

func TestBotOwnerExtend(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 999, "/extend u-aaa 30 2", "private")
	if !strings.Contains(st.texts()[0], "Extended") {
		t.Fatalf("reply = %q", st.texts()[0])
	}
	var total int64
	_ = conn.QueryRow(`SELECT total FROM User WHERE uuid='u-aaa'`).Scan(&total)
	if total != 1073741824+2*1024*1024*1024 {
		t.Fatalf("total = %d", total)
	}
}

func TestBotOwnerList(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 999, "/list", "private")
	if !strings.Contains(st.texts()[0], "alice") {
		t.Fatalf("list = %q", st.texts()[0])
	}
}

func TestTgPollHandlesUpdate(t *testing.T) {
	conn := newBotDB(t)
	msg := &tgUpdate{UpdateID: 7}
	msg.Message = &tgMessage{MessageID: 1, Text: "/start u-aaa"}
	msg.Message.Chat = &struct {
		ID   int64  `json:"id"`
		Type string `json:"type"`
	}{ID: 42, Type: "private"}
	st := startStub(t, []tgUpdate{*msg})
	if n, err := tgPollOnceCtx(context.Background(), conn, "tok", 999); err != nil || n != 1 {
		t.Fatalf("handled %d, want 1", n)
	}
	if len(st.sent) == 0 {
		t.Fatal("no reply sent")
	}
	if got := tgLastUpdate(conn); got != 7 {
		t.Fatalf("last update = %d, want 7", got)
	}
	_ = time.Now()
}
func TestBotActivationRateLimit(t *testing.T) {
	conn := newBotDB(t)
	_, _ = conn.Exec(`UPDATE User SET activation_token_hash = ?, activation_token_expires_at = ? WHERE uuid = 'u-aaa'`,
		"c2f480d4dda9f4522b9f6d590011636d904accfe59f12f9d66a0221c2558e3a2", float64(time.Now().UnixNano())/1e9+3600)
	activateAttempts.Delete(int64(42))
	activateAttempts.Delete(99)
	st := startStub(t, nil)
	for range 5 {
		TgHandleTextWithType(conn, "tok", 999, 42, "/start cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc", "private")
	}
	if !strings.Contains(st.texts()[0], "Linked") {
		t.Fatalf("first attempt should bind, got %q", st.texts()[0])
	}
	st.sent = nil
	TgHandleTextWithType(conn, "tok", 999, 42, "/start cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc", "private")
	if len(st.sent) != 1 || !strings.Contains(st.sent[0]["text"].(string), "Too many") {
		t.Fatalf("6th attempt should be rate-limited, sent=%v", st.sent)
	}
	// A different chat is not affected.
	st.sent = nil
	// A different chat is not rate-limited (it gets invalid-link, not Too many).
	st.sent = nil
	TgHandleTextWithType(conn, "tok", 999, 99, "/start bogus", "private")
	if len(st.sent) == 0 {
		t.Fatal("no reply sent for other chat")
	}
	if strings.Contains(st.sent[0]["text"].(string), "Too many") {
		t.Fatalf("other chat should not be rate-limited, got %q", st.sent[0]["text"])
	}
}

// An unlimited user stays unlimited when traffic is added from the bot.
func TestBotOwnerExtendKeepsUnlimited(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	if _, err := conn.Exec(`UPDATE User SET total = NULL WHERE uuid = 'u-aaa'`); err != nil {
		t.Fatal(err)
	}
	TgHandleTextWithType(conn, "tok", 999, 999, "/extend u-aaa 30 2", "private")
	if !strings.Contains(st.texts()[0], "Extended") {
		t.Fatalf("reply = %q", st.texts()[0])
	}
	var total sql.NullInt64
	if err := conn.QueryRow(`SELECT total FROM User WHERE uuid='u-aaa'`).Scan(&total); err != nil {
		t.Fatal(err)
	}
	if total.Valid {
		t.Fatalf("total = %d, want NULL (unlimited)", total.Int64)
	}
}

func TestBotDashboard(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 999, "/dashboard", "private")
	if len(st.sent) == 0 || !strings.Contains(st.texts()[0], "Dashboard") || !strings.Contains(st.texts()[0], "Users: 1") {
		t.Fatalf("dashboard = %v", st.texts())
	}
	if !strings.Contains(st.texts()[0], "Last backup: 05 Dec 2026") {
		t.Fatalf("dashboard backup = %q", st.texts()[0])
	}
}

func TestBotCreateUserAndInvite(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 999, "/new bob 10 5", "private")
	if len(st.sent) == 0 || !strings.Contains(st.texts()[0], "created") || !strings.Contains(st.texts()[0], "t.me/testbot?start=") {
		t.Fatalf("create = %v", st.texts())
	}
	var total int64
	var expiry, sub string
	var activation sql.NullString
	if err := conn.QueryRow(`SELECT total, expiry_date, sub_token, activation_token_hash FROM User WHERE name='bob'`).Scan(&total, &expiry, &sub, &activation); err != nil {
		t.Fatal(err)
	}
	if total != 5*1024*1024*1024 || len(sub) != 64 || !activation.Valid || activation.String == "" {
		t.Fatalf("created row total=%d sub=%d activation=%v", total, len(sub), activation.Valid)
	}
	wantExpiry := time.Now().UTC().AddDate(0, 0, 10).Format("2006-01-02")
	if expiry != wantExpiry {
		t.Fatalf("expiry = %s, want %s", expiry, wantExpiry)
	}
}

func TestBotUserActions(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	if _, err := conn.Exec(`UPDATE User SET used=123, node_usage='{}' WHERE uuid='u-aaa'`); err != nil {
		t.Fatal(err)
	}
	TgHandleCallbackQuery(conn, "tok", 999, 999, 999, "u:toggle:u-aaa", "cb1")
	var active int
	_ = conn.QueryRow(`SELECT is_active FROM User WHERE uuid='u-aaa'`).Scan(&active)
	if active != 0 {
		t.Fatalf("toggle left active=%d", active)
	}
	TgHandleCallbackQuery(conn, "tok", 999, 999, 999, "u:reset:u-aaa", "cb2")
	var used int64
	var state string
	_ = conn.QueryRow(`SELECT used, node_usage FROM User WHERE uuid='u-aaa'`).Scan(&used, &state)
	if used != 0 || !strings.Contains(state, "__reseed") {
		t.Fatalf("reset used=%d state=%s", used, state)
	}
	oldToken := ""
	_ = conn.QueryRow(`SELECT sub_token FROM User WHERE uuid='u-aaa'`).Scan(&oldToken)
	TgHandleCallbackQuery(conn, "tok", 999, 999, 999, "u:rot:u-aaa", "cb3")
	var newToken string
	_ = conn.QueryRow(`SELECT sub_token FROM User WHERE uuid='u-aaa'`).Scan(&newToken)
	if newToken == "" || newToken == oldToken || !strings.Contains(st.texts()[len(st.texts())-1], "sub.example.com/sub/") {
		t.Fatalf("rotate old=%q new=%q", oldToken, newToken)
	}
}

func TestBotInviteAndOwnerGuard(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 999, "/invite u-aaa", "private")
	if !strings.Contains(st.texts()[0], "t.me/testbot?start=") {
		t.Fatalf("invite = %q", st.texts()[0])
	}
	st.sent = nil
	st.callbacks = nil
	TgHandleCallbackQuery(conn, "tok", 999, 42, 42, "u:toggle:u-aaa", "cb-guard")
	var active int
	_ = conn.QueryRow(`SELECT is_active FROM User WHERE uuid='u-aaa'`).Scan(&active)
	if active != 1 {
		t.Fatalf("non-owner callback mutated active=%d", active)
	}
	if len(st.callbacks) == 0 {
		t.Fatal("guard did not answer callback")
	}
}

func TestBotInlineUserSearch(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	q := &tgInlineQuery{ID: "inline-1", Query: "alice"}
	q.From = &struct {
		ID int64 `json:"id"`
	}{ID: 999}
	TgHandleInlineQuery(conn, "tok", 999, q)
	if len(st.inline) != 1 {
		t.Fatalf("inline answers=%d", len(st.inline))
	}
	results, _ := st.inline[0]["results"].([]any)
	if len(results) != 3 {
		t.Fatalf("inline results=%v", st.inline[0]["results"])
	}
	seen := map[string]bool{}
	for _, raw := range results {
		m, _ := raw.(map[string]any)
		title, _ := m["title"].(string)
		seen[title] = true
		content := fmt.Sprint(m["input_message_content"])
		if strings.Contains(content, "u-aaa") {
			t.Fatalf("inline content leaked UUID: %q", content)
		}
		if strings.Contains(fmt.Sprint(m["reply_markup"]), "callback_data") {
			t.Fatalf("inline result exposes admin callback: %v", m["reply_markup"])
		}
		if title, _ := m["title"].(string); title != "Activation link — alice" && !strings.Contains(fmt.Sprint(m["reply_markup"]), "start=manage_") {
			t.Fatalf("missing manage deep link for %q", title)
		}
	}
	for _, want := range []string{"User detail — alice", "OVPN config — alice", "Activation link — alice"} {
		if !seen[want] {
			t.Fatalf("missing %q in %v", want, seen)
		}
	}
	// A linked user gets their own safe subscription result.
	st.inline = nil
	if _, err := conn.Exec(`UPDATE User SET telegram_chat_id=42 WHERE uuid='u-aaa'`); err != nil {
		t.Fatal(err)
	}
	uq := &tgInlineQuery{ID: "inline-2", Query: ""}
	uq.From = &struct {
		ID int64 `json:"id"`
	}{ID: 42}
	TgHandleInlineQuery(conn, "tok", 999, uq)
	uresults, _ := st.inline[0]["results"].([]any)
	if len(uresults) != 1 {
		t.Fatalf("user results = %v", uresults)
	}
	if title, _ := uresults[0].(map[string]any)["title"].(string); !strings.Contains(title, "My subscription") {
		t.Fatalf("user title = %q", title)
	}
	// A stranger still gets nothing.
	st.inline = nil
	q.From.ID = 77
	TgHandleInlineQuery(conn, "tok", 999, q)
	results, _ = st.inline[0]["results"].([]any)
	if len(results) != 0 {
		t.Fatalf("stranger got %d results", len(results))
	}
}

func TestBotSettingsAndTop(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 999, "/settings", "private")
	if !strings.Contains(st.texts()[0], "Auto backup: on") || !strings.Contains(st.texts()[0], "Sub path: <code>sub</code>") {
		t.Fatalf("settings = %q", st.texts()[0])
	}
	st.sent = nil
	TgHandleTextWithType(conn, "tok", 999, 999, "/top", "private")
	if !strings.Contains(st.texts()[0], "alice") {
		t.Fatalf("top = %q", st.texts()[0])
	}
}

func TestBotSettingsWritable(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 999, "/set subprefix https://vpn.example.com/", "private")
	if !strings.Contains(st.texts()[0], "subprefix") {
		t.Fatalf("set = %q", st.texts()[0])
	}
	var prefix string
	_ = conn.QueryRow(`SELECT subscription_url_prefix FROM Setting LIMIT 1`).Scan(&prefix)
	if prefix != "https://vpn.example.com" {
		t.Fatalf("prefix = %q", prefix)
	}
	st.sent = nil
	TgHandleTextWithType(conn, "tok", 999, 999, "/set backup off", "private")
	var enabled int
	_ = conn.QueryRow(`SELECT auto_backup_enabled FROM Setting LIMIT 1`).Scan(&enabled)
	if enabled != 0 {
		t.Fatalf("backup = %d", enabled)
	}
	TgHandleTextWithType(conn, "tok", 999, 999, "/set backuptime 04:15", "private")
	var tm string
	_ = conn.QueryRow(`SELECT auto_backup_time FROM Setting LIMIT 1`).Scan(&tm)
	if tm != "04:15" {
		t.Fatalf("time = %q", tm)
	}
}

func TestBotAuditView(t *testing.T) {
	conn := newBotDB(t)
	if _, err := conn.Exec(`INSERT INTO audit_logs (ts,actor,action,target,detail) VALUES (?,?,?,?,?)`, float64(time.Now().Unix()), "owner", "User.Create", "alice", ""); err != nil {
		t.Fatal(err)
	}
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 999, "/audit 5", "private")
	if !strings.Contains(st.texts()[0], "User.Create") || !strings.Contains(st.texts()[0], "alice") {
		t.Fatalf("audit = %q", st.texts()[0])
	}
}

func TestBotBackupList(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	oldList := TgAdminListBackups
	t.Cleanup(func() { TgAdminListBackups = oldList })
	TgAdminListBackups = func() ([]TgBackupInfo, error) {
		return []TgBackupInfo{{Name: "ovmanager-auto-1.db", Size: 1024}}, nil
	}
	TgHandleTextWithType(conn, "tok", 999, 999, "/backups", "private")
	if !strings.Contains(st.texts()[0], "ovmanager-auto-1.db") || !strings.Contains(st.texts()[0], "restore in the web panel") {
		t.Fatalf("backups = %q", st.texts()[0])
	}
	if strings.Contains(fmt.Sprint(st.sent[0]["reply_markup"]), "b:restore") {
		t.Fatalf("restore inline button should not exist")
	}
}

func TestBotInlineActionFromOtherChatAuthorizedByUser(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	// Simulates an inline result posted in chat 42 by the owner (user 999).
	TgHandleCallbackQuery(conn, "tok", 999, 42, 999, "u:toggle:u-aaa", "inline-guard")
	var active int
	_ = conn.QueryRow(`SELECT is_active FROM User WHERE uuid='u-aaa'`).Scan(&active)
	if active != 0 {
		t.Fatalf("owner inline action was rejected; active=%d", active)
	}
	if len(st.sent) == 0 {
		t.Fatal("no action response")
	}
	// Admin output must go to the owner's private chat, not the group.
	if got, _ := st.sent[len(st.sent)-1]["chat_id"].(float64); int64(got) != 999 {
		t.Fatalf("response chat_id = %v, want 999", st.sent[len(st.sent)-1]["chat_id"])
	}
	// A non-owner in the same chat still cannot mutate.
	_, _ = conn.Exec(`UPDATE User SET is_active=1 WHERE uuid='u-aaa'`)
	TgHandleCallbackQuery(conn, "tok", 999, 42, 42, "u:toggle:u-aaa", "inline-guard-2")
	_ = conn.QueryRow(`SELECT is_active FROM User WHERE uuid='u-aaa'`).Scan(&active)
	if active != 1 {
		t.Fatalf("non-owner inline action mutated; active=%d", active)
	}
}

func TestBotAdminSecondAccount(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	if _, err := conn.Exec(`INSERT INTO TelegramAdmin (chat_id,label,added_at) VALUES (777,'second-account',0)`); err != nil {
		t.Fatal(err)
	}
	TgHandleCallbackQuery(conn, "tok", 999, 777, 777, "u:toggle:u-aaa", "ma1")
	var active int
	_ = conn.QueryRow(`SELECT is_active FROM User WHERE uuid='u-aaa'`).Scan(&active)
	if active != 0 {
		t.Fatalf("second account action failed, active=%d", active)
	}
	if len(st.sent) == 0 {
		t.Fatal("no second-account response")
	}
	if got, _ := st.sent[len(st.sent)-1]["chat_id"].(float64); int64(got) != 777 {
		t.Fatalf("response chat = %v, want 777", st.sent[len(st.sent)-1]["chat_id"])
	}
	// Non-admin still blocked.
	_, _ = conn.Exec(`UPDATE User SET is_active=1 WHERE uuid='u-aaa'`)
	TgHandleCallbackQuery(conn, "tok", 999, 42, 42, "u:toggle:u-aaa", "ma2")
	_ = conn.QueryRow(`SELECT is_active FROM User WHERE uuid='u-aaa'`).Scan(&active)
	if active != 1 {
		t.Fatalf("non-admin mutated, active=%d", active)
	}
}

func TestBotManageDeepLink(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 999, "/start manage_u-aaa", "private")
	if len(st.sent) == 0 || !strings.Contains(st.texts()[0], "Manage alice") {
		t.Fatalf("manage deep link = %v", st.texts())
	}
	st.sent = nil
	TgHandleTextWithType(conn, "tok", 999, 42, "/start manage_u-aaa", "private")
	if len(st.sent) == 0 || !strings.Contains(st.texts()[0], "Admin only") {
		t.Fatalf("non-admin manage = %v", st.texts())
	}
}

func TestBotAdminStartIsDashboardAndMenuHasNoDashSettings(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 999, "/start", "private")
	if len(st.sent) == 0 || !strings.Contains(st.texts()[0], "Dashboard") || !strings.Contains(st.texts()[0], "Settings") {
		t.Fatalf("start = %v", st.texts())
	}
	if strings.Contains(st.texts()[0], "/users") {
		t.Fatalf("start lists commands: %q", st.texts()[0])
	}
	markup := fmt.Sprint(st.sent[0]["reply_markup"])
	if strings.Contains(markup, "callback_data:dash") || strings.Contains(markup, "callback_data:settings") {
		t.Fatalf("dashboard/settings buttons still present: %s", markup)
	}
}

func TestBotCallbackEditsMessage(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	TgHandleCallbackQuery(conn, "tok", 999, 999, 999, "users:0", "edit-1", 555)
	if len(st.edited) == 0 {
		t.Fatalf("no edit call; sent=%v", st.sent)
	}
	if got, _ := st.edited[0]["message_id"].(float64); int(got) != 555 {
		t.Fatalf("edited message_id = %v", st.edited[0]["message_id"])
	}
	if len(st.sent) != 0 {
		t.Fatalf("callback sent a new message instead of editing: %v", st.sent)
	}
}

func TestUserExpiryAlertsOncePerStep(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	if _, err := conn.Exec(`UPDATE User SET telegram_chat_id=42, used=1073741824 WHERE uuid='u-aaa'`); err != nil {
		t.Fatal(err)
	}
	steps := []int{7, 2, 1}
	for _, days := range steps {
		expiry := time.Now().UTC().AddDate(0, 0, days).Format("2006-01-02")
		if _, err := conn.Exec(`UPDATE User SET expiry_date=? WHERE uuid='u-aaa'`, expiry); err != nil {
			t.Fatal(err)
		}
		if got := checkUserExpiryAlerts(conn); got != 1 {
			t.Fatalf("step %d sent=%d", days, got)
		}
		if got := checkUserExpiryAlerts(conn); got != 0 {
			t.Fatalf("step %d duplicated", days)
		}
	}
	if len(st.sent) != 3 {
		t.Fatalf("sent=%d, want 3", len(st.sent))
	}
	for _, m := range st.sent {
		if id, _ := m["chat_id"].(float64); int64(id) != 42 {
			t.Fatalf("expiry alert sent to chat %v, want user 42", m["chat_id"])
		}
	}
}

func TestBotActivationShowsUsageAndDate(t *testing.T) {
	activateAttempts.Delete(int64(42))
	conn := newBotDB(t)
	_, _ = conn.Exec(`UPDATE User SET used=322122547200, total=536870912000, expiry_date='2030-01-01T00:00:00Z', activation_token_hash=?, activation_token_expires_at=? WHERE uuid='u-aaa'`,
		"e0e77a507412b120f6ede61f62295b1a7b2ff19d3dcc8f7253e51663470c888e", float64(time.Now().UnixNano())/1e9+3600)
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 42, "/start aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "private")
	if len(st.sent) == 0 {
		t.Fatal("no activation reply")
	}
	text := st.texts()[0]
	if !strings.Contains(text, "300.0 GiB") || !strings.Contains(text, "01 Jan 2030") || strings.Contains(text, "T00:00") {
		t.Fatalf("activation status = %q", text)
	}
}

func TestAdminThresholdDoesNotSendExpiryAlerts(t *testing.T) {
	conn := newBotDB(t)
	expiry := time.Now().UTC().AddDate(0, 0, 2).Format("2006-01-02")
	if _, err := conn.Exec(`UPDATE User SET expiry_date=? WHERE uuid='u-aaa'`, expiry); err != nil {
		t.Fatal(err)
	}
	st := startStub(t, nil)
	if got := checkThresholdAlerts(conn); got != 0 {
		t.Fatalf("admin threshold sent %d expiry alerts", got)
	}
	if len(st.sent) != 0 {
		t.Fatalf("admin received expiry threshold: %v", st.texts())
	}
}

func TestBotActivationInviteAndRevoke(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 999, "/invite u-aaa", "private")
	var hash, expires sql.NullString
	_ = conn.QueryRow(`SELECT activation_token_hash, activation_token_expires_at FROM User WHERE uuid='u-aaa'`).Scan(&hash, &expires)
	if !hash.Valid || hash.String == "" || expires.Valid {
		t.Fatalf("invite should persist only a hash with no expiry: %v %v", hash, expires)
	}
	TgHandleTextWithType(conn, "tok", 999, 999, "/revoke u-aaa", "private")
	_ = conn.QueryRow(`SELECT activation_token_hash, activation_token_expires_at FROM User WHERE uuid='u-aaa'`).Scan(&hash, &expires)
	if hash.Valid || expires.Valid {
		t.Fatalf("revoke left token: %v %v", hash, expires)
	}
	if !strings.Contains(st.texts()[len(st.texts())-1], "revoked") {
		t.Fatalf("revoke reply = %q", st.texts()[len(st.texts())-1])
	}
}

func TestBotUsersPaginationAndBack(t *testing.T) {
	conn := newBotDB(t)
	for i := 0; i < 24; i++ {
		if _, err := conn.Exec(`INSERT INTO User (uuid, sub_token, name, total, used, expiry_date, is_active, max_logins) VALUES (?, '', ?, NULL, 0, '2030-01-01', 1, 1)`, fmt.Sprintf("u-%02d", i), fmt.Sprintf("user%02d", i)); err != nil {
			t.Fatal(err)
		}
	}
	st := startStub(t, nil)
	TgHandleCallbackQuery(conn, "tok", 999, 999, 999, "users:0", "u1", 100)
	if len(st.edited) == 0 {
		t.Fatalf("users page did not edit: %v", st.sent)
	}
	page1 := fmt.Sprint(st.edited[0]["text"])
	if !strings.Contains(page1, "page 1/2") || !strings.Contains(fmt.Sprint(st.edited[0]["reply_markup"]), "users:20") || !strings.Contains(fmt.Sprint(st.edited[0]["reply_markup"]), "⬅️ Back") {
		t.Fatalf("page1 = %q / %v", page1, st.edited[0]["reply_markup"])
	}
	st.edited = nil
	TgHandleCallbackQuery(conn, "tok", 999, 999, 999, "users:20", "u2", 101)
	if len(st.edited) == 0 {
		t.Fatal("page2 not edited")
	}
	page2 := fmt.Sprint(st.edited[0]["text"])
	if !strings.Contains(page2, "page 2/2") || !strings.Contains(fmt.Sprint(st.edited[0]["reply_markup"]), "users:0") {
		t.Fatalf("page2 = %q / %v", page2, st.edited[0]["reply_markup"])
	}
}

func TestBotUserLookupIsCaseInsensitive(t *testing.T) {
	conn := newBotDB(t)
	if _, err := conn.Exec(`INSERT INTO User (id, uuid, sub_token, name, total, used, expiry_date, is_active, max_logins) VALUES (2, 'u-mod', 'tok-mod', 'Mod', NULL, 0, '2030-01-01', 1, 1)`); err != nil {
		t.Fatal(err)
	}
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 999, "/user mod", "private")
	if !strings.Contains(st.texts()[0], "Mod") {
		t.Fatalf("case-insensitive /user failed: %q", st.texts()[0])
	}
	st.sent = nil
	q := &tgInlineQuery{ID: "inline-case", Query: "mod"}
	q.From = &struct {
		ID int64 `json:"id"`
	}{ID: 999}
	TgHandleInlineQuery(conn, "tok", 999, q)
	if len(st.inline) == 0 {
		t.Fatal("no inline answer")
	}
	if !strings.Contains(fmt.Sprint(st.inline[0]["results"]), "Mod") {
		t.Fatalf("case-insensitive inline failed: %v", st.inline[0]["results"])
	}
}

func TestBotAdminCannotRedeemCustomerActivation(t *testing.T) {
	conn := newBotDB(t)
	activateAttempts.Delete(int64(999))
	_, _ = conn.Exec(`UPDATE User SET activation_token_hash=?, activation_token_expires_at=? WHERE uuid='u-aaa'`,
		"e0e77a507412b120f6ede61f62295b1a7b2ff19d3dcc8f7253e51663470c888e", float64(time.Now().UnixNano())/1e9+3600)
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 999, "/start aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "private")
	if !strings.Contains(st.texts()[0], "cannot redeem") {
		t.Fatalf("admin redemption reply = %q", st.texts()[0])
	}
	var chat sql.NullInt64
	var hash sql.NullString
	_ = conn.QueryRow(`SELECT telegram_chat_id, activation_token_hash FROM User WHERE uuid='u-aaa'`).Scan(&chat, &hash)
	if chat.Valid || !hash.Valid || hash.String == "" {
		t.Fatalf("admin consumed token: chat=%v hash=%v", chat, hash)
	}
}

func TestBotAdminSecondAccountManagement(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	if _, err := conn.Exec(`INSERT INTO TelegramAdmin (chat_id,label,added_at) VALUES (777,'second-account',0)`); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.Exec(`INSERT INTO Node (id,name,address,status) VALUES (1,'edge','127.0.0.1',1)`); err != nil {
		t.Fatal(err)
	}

	TgHandleTextWithType(conn, "tok", 999, 777, "/nodes", "private")
	if len(st.sent) == 0 {
		t.Fatal("second account /nodes returned nothing")
	}
	markup := fmt.Sprint(st.sent[len(st.sent)-1]["reply_markup"])
	if !strings.Contains(markup, "n:show:1") || !strings.Contains(markup, "dash") {
		t.Fatalf("second account node keyboard = %s", markup)
	}

	st.sent = nil
	TgHandleCallbackQuery(conn, "tok", 999, 777, 777, "ext:u-aaa", "d-ext")
	if len(st.sent) == 0 {
		t.Fatal("second account guided extend returned nothing")
	}
	if txt := st.texts()[0]; !strings.Contains(txt, "Extend") {
		t.Fatalf("second account extend = %q", txt)
	}
	if !strings.Contains(fmt.Sprint(st.sent[len(st.sent)-1]["reply_markup"]), "ext:days:u-aaa:7") {
		t.Fatalf("second account extend keyboard = %v", st.sent[len(st.sent)-1]["reply_markup"])
	}

	st.sent = nil
	TgHandleCallbackQuery(conn, "tok", 999, 42, 42, "ext:u-aaa", "non-admin-ext")
	if len(st.sent) != 0 {
		t.Fatalf("non-admin guided extend replied: %v", st.texts())
	}
}

func TestBotExtendReportsWriteFailure(t *testing.T) {
	conn := newBotDB(t)
	if _, err := conn.Exec(`CREATE TRIGGER fail_user_update BEFORE UPDATE ON User BEGIN SELECT RAISE(ABORT, 'boom'); END`); err != nil {
		t.Fatal(err)
	}
	st := startStub(t, nil)
	TgHandleTextWithType(conn, "tok", 999, 999, "/extend u-aaa 30", "private")
	got := st.texts()[0]
	if !strings.Contains(got, "Could not extend") || strings.Contains(got, "Extended") {
		t.Fatalf("reply = %q", got)
	}
}

func TestBotRotateReportsWriteFailure(t *testing.T) {
	conn := newBotDB(t)
	if _, err := conn.Exec(`CREATE TRIGGER fail_user_update BEFORE UPDATE ON User BEGIN SELECT RAISE(ABORT, 'boom'); END`); err != nil {
		t.Fatal(err)
	}
	st := startStub(t, nil)
	TgHandleCallbackQuery(conn, "tok", 999, 999, 999, "u:rot:u-aaa", "cb-rot")
	got := st.texts()[len(st.texts())-1]
	if !strings.Contains(got, "Could not rotate") || strings.Contains(got, "subscription link") {
		t.Fatalf("reply = %q", got)
	}
}

func resetExtDaysSeen() {
	tgExtDaysSeen.Range(func(k, v any) bool { tgExtDaysSeen.Delete(k); return true })
}

func TestBotCallbackExtDaysExtends(t *testing.T) {
	resetExtDaysSeen()
	conn := newBotDB(t)
	st := startStub(t, nil)
	// alice starts at expiry 2030-01-01; the +7d button must extend her by a week.
	TgHandleCallbackQuery(conn, "tok", 999, 999, 999, "ext:days:u-aaa:7", "cb-extdays")
	var expiry string
	if err := conn.QueryRow(`SELECT expiry_date FROM User WHERE uuid='u-aaa'`).Scan(&expiry); err != nil {
		t.Fatal(err)
	}
	if expiry != "2030-01-08" {
		t.Fatalf("expiry after +7d = %s, want 2030-01-08 (sent=%v)", expiry, st.texts())
	}
	if len(st.texts()) == 0 || !strings.Contains(st.texts()[len(st.texts())-1], "Extended") {
		t.Fatalf("reply = %v", st.texts())
	}
}

func TestBotCallbackUserRowOpensDetail(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	TgHandleCallbackQuery(conn, "tok", 999, 999, 999, "u:u-aaa", "cb-row")
	if len(st.sent) == 0 {
		t.Fatal("user-row tap replied nothing")
	}
	joined := strings.Join(st.texts(), "\n")
	if !strings.Contains(joined, "alice") {
		t.Fatalf("detail reply = %q", joined)
	}
	markup := fmt.Sprint(st.sent[len(st.sent)-1]["reply_markup"])
	if !strings.Contains(markup, "u:toggle:u-aaa") {
		t.Fatalf("detail keyboard = %v", markup)
	}
}

func TestBotEditedMutationIgnored(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	tgHandleEditedText(conn, "tok", 999, 999, "/extend u-aaa 7", "private")
	var expiry string
	_ = conn.QueryRow(`SELECT expiry_date FROM User WHERE uuid='u-aaa'`).Scan(&expiry)
	if expiry != "2030-01-01" {
		t.Fatalf("edited /extend mutated expiry to %s", expiry)
	}
	if len(st.sent) == 0 || !strings.Contains(st.texts()[0], "Edited action commands are ignored") {
		t.Fatalf("edited reply = %v", st.texts())
	}
	// Read-only edited commands still pass through.
	st.sent = nil
	tgHandleEditedText(conn, "tok", 999, 999, "/me", "private")
	if len(st.sent) == 0 || !strings.Contains(st.texts()[0], "Not linked") {
		t.Fatalf("edited /me reply = %v", st.texts())
	}
}

func TestBotNodesStrangerGated(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	_, _ = conn.Exec(`INSERT INTO Node (id, name, status) VALUES (1, 'secret-node', 1)`)
	TgHandleTextWithType(conn, "tok", 999, 42, "/nodes", "private")
	joined := strings.Join(st.texts(), "\n")
	if strings.Contains(joined, "secret-node") || strings.Contains(joined, "online") {
		t.Fatalf("stranger saw nodes: %q", joined)
	}
	// The linked customer still sees node status.
	_, _ = conn.Exec(`UPDATE User SET telegram_chat_id = 42 WHERE uuid = 'u-aaa'`)
	st.sent = nil
	TgHandleTextWithType(conn, "tok", 999, 42, "/nodes", "private")
	if !strings.Contains(strings.Join(st.texts(), "\n"), "secret-node") {
		t.Fatalf("linked customer nodes = %v", st.texts())
	}
}

func TestBotCallbackExtDaysDoubleTap(t *testing.T) {
	resetExtDaysSeen()
	conn := newBotDB(t)
	st := startStub(t, nil)
	data := "ext:days:u-aaa:7"
	TgHandleCallbackQuery(conn, "tok", 999, 999, 999, data, "cb-tap1")
	TgHandleCallbackQuery(conn, "tok", 999, 999, 999, data, "cb-tap2")
	var expiry string
	_ = conn.QueryRow(`SELECT expiry_date FROM User WHERE uuid='u-aaa'`).Scan(&expiry)
	if expiry != "2030-01-08" {
		t.Fatalf("expiry after double tap = %s, want single +7d (2030-01-08)", expiry)
	}
	if !strings.Contains(st.texts()[len(st.texts())-1], "Already applied") {
		t.Fatalf("second reply = %v", st.texts())
	}
}

func TestBotCallbackKickAndBackupRun(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	TgHandleCallbackQuery(conn, "tok", 999, 999, 999, "u:kick:u-aaa", "cb-kick")
	if !strings.Contains(strings.Join(st.texts(), "\n"), "Kicked 0 session") {
		t.Fatalf("kick reply = %v", st.texts())
	}
	oldBackup := TgAdminBackup
	TgAdminBackup = func() (string, error) { return "/var/backups/panel/test.tar.gz", nil }
	t.Cleanup(func() { TgAdminBackup = oldBackup })
	st.sent = nil
	TgHandleCallbackQuery(conn, "tok", 999, 999, 999, "backup:run", "cb-backup")
	if !strings.Contains(strings.Join(st.texts(), "\n"), "Backup created") {
		t.Fatalf("backup reply = %v", st.texts())
	}
}

func TestBotCallbackDeleteUndoFlow(t *testing.T) {
	conn := newBotDB(t)
	st := startStub(t, nil)
	var mu sync.Mutex
	var deleted []int64
	oldHook, oldWindow := TgAdminDeleteUser, tgUndoWindow
	TgAdminDeleteUser = func(_ *sql.DB, id int64) error {
		mu.Lock()
		defer mu.Unlock()
		deleted = append(deleted, id)
		return nil
	}
	tgUndoWindow = 40 * time.Millisecond
	t.Cleanup(func() { TgAdminDeleteUser = oldHook; tgUndoWindow = oldWindow })
	count := func() int { mu.Lock(); defer mu.Unlock(); return len(deleted) }

	TgHandleCallbackQuery(conn, "tok", 999, 999, 999, "u:del:u-aaa", "cb-del")
	if !strings.Contains(strings.Join(st.texts(), "\n"), "Delete") {
		t.Fatalf("confirm reply = %v", st.texts())
	}
	TgHandleCallbackQuery(conn, "tok", 999, 999, 999, "u:delok:u-aaa", "cb-delok")
	TgHandleCallbackQuery(conn, "tok", 999, 999, 999, "u:undel:u-aaa", "cb-undel")
	if count() != 0 {
		t.Fatalf("undo failed, hook called %d times", count())
	}
	// Without undo, the queued delete executes when the window expires
	// (driven synchronously here; the timer calls the same function).
	TgHandleCallbackQuery(conn, "tok", 999, 999, 999, "u:delok:u-aaa", "cb-delok2")
	v, ok := tgPendingDeletes.Load(int64(999))
	if !ok {
		t.Fatal("no pending delete queued")
	}
	pend, _ := v.(*tgPendingDelete)
	tgExecutePendingDelete(999, "tok", pend)
	if count() != 1 {
		t.Fatalf("queued delete hook calls = %d, want 1", count())
	}
}

func TestTgPollBackoff(t *testing.T) {
	cases := map[int]time.Duration{0: 0, 1: time.Second, 2: 2 * time.Second, 3: 4 * time.Second, 5: 16 * time.Second, 6: 30 * time.Second, 100: 30 * time.Second}
	for in, want := range cases {
		if got := tgPollBackoff(in); got != want {
			t.Errorf("tgPollBackoff(%d) = %v, want %v", in, got, want)
		}
	}
}
