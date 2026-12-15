// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

package telemetry

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"database/sql/driver"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"log"
	"math"
	"mime/multipart"
	"modernc.org/sqlite"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/anonysec/OVManager/internal/audit"
	"github.com/anonysec/OVManager/internal/node"
)

// Telegram management bot: users activate via an owner-provided link
// (/start <user-uuid>), then see their own subscription status. Extend and
// user management stay admin-side (admin chat only). The poller is long-poll
// (getUpdates with a 50s server timeout), one goroutine.

var activateAttempts sync.Map // chatID -> []time.Time (sliding 10min window, max 5)

var telegramClient = &http.Client{
	Transport: &http.Transport{
		MaxIdleConns:        10,
		IdleConnTimeout:     90 * time.Second,
		MaxIdleConnsPerHost: 5,
	},
}

// BotSettingsChanged is signaled by the settings handler after a bot
// config write; the bot loop re-reads settings on this signal instead of
// polling the DB.
var BotSettingsChanged = make(chan struct{}, 1)

func NotifyBotSettingsChanged() {
	select {
	case BotSettingsChanged <- struct{}{}:
	default:
	}
}

var telegramBotOnce sync.Once

type tgUpdate struct {
	UpdateID      int              `json:"update_id"`
	Message       *tgMessage       `json:"message"`
	EditedMessage *tgMessage       `json:"edited_message"`
	CallbackQuery *tgCallbackQuery `json:"callback_query"`
	InlineQuery   *tgInlineQuery   `json:"inline_query"`
}

type tgInlineQuery struct {
	ID    string `json:"id"`
	Query string `json:"query"`
	From  *struct {
		ID int64 `json:"id"`
	} `json:"from"`
}

type tgMessage struct {
	MessageID int `json:"message_id"`
	Chat      *struct {
		ID   int64  `json:"id"`
		Type string `json:"type"`
	} `json:"chat"`
	Text string `json:"text"`
}

type tgCallbackQuery struct {
	ID   string `json:"id"`
	From *struct {
		ID int64 `json:"id"`
	} `json:"from"`
	Message *struct {
		MessageID int `json:"message_id"`
		Chat      *struct {
			ID int64 `json:"id"`
		} `json:"chat"`
	} `json:"message"`
	Data string `json:"data"`
}

type tgPollResult struct {
	Ok     bool       `json:"ok"`
	Result []tgUpdate `json:"result"`
}

type tgUser struct {
	ID        int64
	UUID      string
	SubToken  string
	Name      string
	Total     sql.NullInt64
	Used      sql.NullInt64
	Expiry    sql.NullString
	IsActive  int64
	MaxLogins sql.NullInt64
	ChatID    sql.NullInt64
}

func tgBotToken(db *sql.DB) (string, int64, bool) {
	if db == nil {
		return "", 0, false
	}
	var stored string
	var enabled sql.NullInt64
	var ownerID sql.NullInt64
	err := db.QueryRow(`SELECT bot_token, bot_enabled, owner_telegram_id FROM Setting LIMIT 1`).
		Scan(&stored, &enabled, &ownerID)
	if err != nil || !enabled.Valid || enabled.Int64 == 0 || !ownerID.Valid || ownerID.Int64 == 0 {
		return "", 0, false
	}
	tok := plainToken(db, stored)
	if tok == "" {
		return "", 0, false
	}
	return tok, ownerID.Int64, true
}

func tgLastUpdate(db *sql.DB) int64 {
	var v sql.NullInt64
	if err := db.QueryRow(`SELECT telegram_last_update_id FROM Setting ORDER BY id LIMIT 1`).Scan(&v); err != nil && err != sql.ErrNoRows {
		log.Printf("telegram: read update offset: %v", err)
	}
	if v.Valid {
		return v.Int64
	}
	return 0
}

func tgSetLastUpdate(db *sql.DB, id int64) {
	if _, err := db.Exec(`UPDATE Setting SET telegram_last_update_id = ? WHERE id = (SELECT MIN(id) FROM Setting)`, id); err != nil {
		log.Printf("telegram: save update offset: %v", err)
	}
}

func formatBytes(n int64) string {
	if n <= 0 {
		return "0 B"
	}
	units := []string{"B", "KiB", "MiB", "GiB", "TiB", "PiB"}
	f := float64(n)
	i := 0
	for f >= 1024 && i < len(units)-1 {
		f /= 1024
		i++
	}
	if i == 0 {
		return fmt.Sprintf("%d B", n)
	}
	return fmt.Sprintf("%.1f %s", f, units[i])
}

func parseUserDate(raw string) (time.Time, error) {
	raw = strings.TrimSpace(raw)
	for _, layout := range []string{time.RFC3339, "2006-01-02T15:04:05", "2006-01-02 15:04:05", "2006-01-02"} {
		if t, err := time.Parse(layout, raw); err == nil {
			return t, nil
		}
	}
	return time.Time{}, fmt.Errorf("unrecognized date %q", raw)
}

func formatUserDate(t time.Time) string { return t.Format("02 Jan 2006") }

func formatDate(raw string) string {
	t, err := parseUserDate(raw)
	if err != nil {
		return strings.TrimSpace(raw)
	}
	return formatUserDate(t)
}

func tgSend(token string, chatID int64, text string) bool {
	body, err := json.Marshal(map[string]any{"chat_id": chatID, "text": text, "parse_mode": "HTML"})
	if err != nil {
		return false
	}
	req, err := http.NewRequest(http.MethodPost, telegramAPIBase+"/bot"+token+"/sendMessage", bytes.NewReader(body))
	if err != nil {
		return false
	}
	req.Header.Set("Content-Type", "application/json")
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	resp, err := telegramClient.Do(req.WithContext(ctx))
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false
	}
	var out struct {
		Ok bool `json:"ok"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return false
	}
	return out.Ok
}

// tgSendKB posts one message with an optional inline keyboard.
func tgSendKB(token string, chatID int64, text string, markup any) bool {
	payload := map[string]any{"chat_id": chatID, "text": text, "parse_mode": "HTML"}
	if markup != nil {
		payload["reply_markup"] = markup
	}
	return tgPost(token, "sendMessage", payload)
}

// tgEditKB edits one bot message in place. Callers fall back to a new message
// when Telegram refuses the edit (old/inline/inaccessible message).
func tgEditKB(token string, chatID int64, messageID int, text string, markup any) bool {
	payload := map[string]any{"chat_id": chatID, "message_id": messageID, "text": text, "parse_mode": "HTML"}
	if markup != nil {
		payload["reply_markup"] = markup
	}
	return tgPost(token, "editMessageText", payload)
}

// userMenuKB returns the main user keyboard.
func userMenuKB() any {
	return map[string]any{"inline_keyboard": [][]map[string]any{
		{{"text": "📊 Status", "callback_data": "me"}, {"text": "📥 Config", "callback_data": "ovpn"}},
		{{"text": "🔗 Subscription", "callback_data": "sub"}, {"text": "🖥 Nodes", "callback_data": "nodes"}},
		{{"text": "💾 Balance", "callback_data": "balance"}, {"text": "ℹ️ Help", "callback_data": "help"}},
	}}
}

// ownerMenuKB returns the owner keyboard.
func ownerMenuKB() any {
	return map[string]any{"inline_keyboard": [][]map[string]any{
		{{"text": "📋 Users", "callback_data": "users:0"}, {"text": "🖥 Nodes", "callback_data": "nodes"}},
		{{"text": "➕ New user", "callback_data": "newhelp"}, {"text": "💾 Backups", "callback_data": "backups"}},
		{{"text": "📜 Audit", "callback_data": "audit"}, {"text": "📈 Top traffic", "callback_data": "top"}},
		{{"text": "ℹ️ Help", "callback_data": "help"}},
	}}
}

func menuWithBack(base any, callback string) any {
	m, ok := base.(map[string]any)
	if !ok {
		return base
	}
	rows, _ := m["inline_keyboard"].([][]map[string]any)
	rows = append(rows, []map[string]any{{"text": "⬅️ Back", "callback_data": callback}})
	return map[string]any{"inline_keyboard": rows}
}

func ownerMenuBackKB() any { return menuWithBack(ownerMenuKB(), "dash") }
func userMenuBackKB() any  { return menuWithBack(userMenuKB(), "me") }
func singleBackKB(callback string) any {
	return map[string]any{"inline_keyboard": [][]map[string]any{{{"text": "⬅️ Back", "callback_data": callback}}}}
}

// retryKB returns a retry keyboard (back to activation).
func retryKB() any {
	return map[string]any{"inline_keyboard": [][]map[string]any{
		{{"text": "🔄 Retry", "callback_data": "retry"}, {"text": "ℹ️ Help", "callback_data": "help"}},
	}}
}

// tgSendDocument posts a document (e.g., .ovpn config file).
func TgSendDocumentExported(token string, chatID int64, filename string, content []byte, caption string) bool {
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	_ = w.WriteField("chat_id", strconv.FormatInt(chatID, 10))
	if caption != "" {
		_ = w.WriteField("caption", caption)
	}
	pw, err := w.CreateFormFile("document", filename)
	if err != nil {
		return false
	}
	if _, err := pw.Write(content); err != nil {
		return false
	}
	if err := w.Close(); err != nil {
		return false
	}
	req, err := http.NewRequest(http.MethodPost, telegramAPIBase+"/bot"+token+"/sendDocument", &buf)
	if err != nil {
		return false
	}
	req.Header.Set("Content-Type", w.FormDataContentType())
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	resp, err := telegramClient.Do(req.WithContext(ctx))
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false
	}
	var out struct {
		Ok bool `json:"ok"`
	}
	return json.NewDecoder(resp.Body).Decode(&out) == nil && out.Ok
}

// tgPost posts a JSON payload to a Bot API method; errors swallowed.
func tgPost(token, method string, payload map[string]any) bool {
	body, err := json.Marshal(payload)
	if err != nil {
		return false
	}
	req, err := http.NewRequest(http.MethodPost, telegramAPIBase+"/bot"+token+"/"+method, bytes.NewReader(body))
	if err != nil {
		return false
	}
	req.Header.Set("Content-Type", "application/json")
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	resp, err := telegramClient.Do(req.WithContext(ctx))
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false
	}
	var out struct {
		Ok bool `json:"ok"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return false
	}
	return out.Ok
}

// tgAnswerCallback answers a callback query (stops loading spinner).
func tgAnswerCallback(token, callbackID, text string) {
	tgPost(token, "answerCallbackQuery", map[string]any{"callback_query_id": callbackID, "text": text})
}

func userByUUID(db *sql.DB, uuid string) (*tgUser, error) {
	u := &tgUser{}
	err := db.QueryRow(`SELECT id, uuid, COALESCE(sub_token,''), name, total, used, expiry_date, is_active, max_logins, telegram_chat_id FROM User WHERE uuid = ?`, uuid).
		Scan(&u.ID, &u.UUID, &u.SubToken, &u.Name, &u.Total, &u.Used, &u.Expiry, &u.IsActive, &u.MaxLogins, &u.ChatID)
	if err != nil {
		return nil, err
	}
	return u, nil
}

func userByChat(db *sql.DB, chatID int64) (*tgUser, error) {
	u := &tgUser{}
	err := db.QueryRow(`SELECT id, uuid, COALESCE(sub_token,''), name, total, used, expiry_date, is_active, max_logins, telegram_chat_id FROM User WHERE telegram_chat_id = ?`, chatID).
		Scan(&u.ID, &u.UUID, &u.SubToken, &u.Name, &u.Total, &u.Used, &u.Expiry, &u.IsActive, &u.MaxLogins, &u.ChatID)
	if err != nil {
		return nil, err
	}
	return u, nil
}

func statusText(u *tgUser) string {
	used := formatBytes(u.Used.Int64)
	total := "∞"
	if u.Total.Valid && u.Total.Int64 > 0 {
		total = formatBytes(u.Total.Int64)
	}
	expiry := "—"
	if u.Expiry.Valid && u.Expiry.String != "" {
		expiry = formatDate(u.Expiry.String)
	}
	active := "active"
	if u.IsActive == 0 {
		active = "disabled"
	}
	return fmt.Sprintf("%s · %s\nUsed %s / %s\nExpires %s", html.EscapeString(u.Name), active, used, total, expiry)
}

// subURL builds the subscription URL for a user from settings.
func subURL(db *sql.DB, subToken string) string {
	if db == nil || subToken == "" {
		return ""
	}
	var prefix, subPath, domain string
	row := db.QueryRow(`SELECT COALESCE(subscription_url_prefix,''), COALESCE(subscription_path,'sub'), COALESCE(panel_domain,'') FROM Setting LIMIT 1`)
	if err := row.Scan(&prefix, &subPath, &domain); err != nil {
		return ""
	}
	prefix = strings.TrimSpace(prefix)
	if prefix == "" {
		// Match the panel: PublicUrl is the external subscription origin.
		prefix = strings.TrimSpace(os.Getenv("PublicUrl"))
	}
	if prefix == "" {
		// No explicit prefix: use the configured subscription domain. A
		// localhost fallback would hand every Telegram user a dead link.
		domain = strings.TrimSpace(domain)
		if domain == "" {
			return ""
		}
		prefix = "https://" + domain + "/"
	}
	if !strings.HasSuffix(prefix, "/") {
		prefix += "/"
	}
	subPath = strings.Trim(subPath, "/")
	if subPath == "" {
		subPath = "sub"
	}
	return prefix + subPath + "/" + subToken
}

// ovpnConfigForUser returns the OVPN config bytes for the user's first node.
func ovpnConfigForUser(db *sql.DB, uuid string) []byte {
	var userID int64
	if err := db.QueryRow(`SELECT id FROM User WHERE uuid = ?`, uuid).Scan(&userID); err != nil {
		return nil
	}
	var nodeID int64
	if err := db.QueryRow(`SELECT id FROM Node WHERE COALESCE(status,0) = 1 ORDER BY id LIMIT 1`).Scan(&nodeID); err != nil {
		return nil
	}
	return node.DownloadOVPNClient(userID, nodeID, db)
}

var (
	ErrActivationInvalid    = errors.New("activation token invalid or expired")
	ErrActivationInactive   = errors.New("user account is inactive")
	ErrActivationConflict   = errors.New("activation token already used")
	ErrActivationExhausted  = errors.New("activation redemption exhausted retries")
	ErrActivationNotPrivate = errors.New("binding is available only in a private chat")
)

type msgCtx struct {
	db        *sql.DB
	token     string
	ownerID   int64
	chatID    int64
	arg       string
	chatType  string
	messageID int
}

// reply edits the message that carried a button, or sends a fresh one when
// there is no editable message (commands and deep links).
func (m *msgCtx) reply(text string, markup any) bool {
	if m.messageID != 0 {
		if tgEditKB(m.token, m.chatID, m.messageID, text, markup) {
			return true
		}
	}
	return tgSendKB(m.token, m.chatID, text, markup)
}

type tgCommand func(m *msgCtx)

var tgCommands = map[string]tgCommand{
	"/me": cmdMe, "/status": cmdMe,
	"/subscription": cmdSubscription, "/sub": cmdSubscription, "/link": cmdSubscription,
	"/ovpn": cmdOVPN, "/download": cmdOVPN,
	"/help": cmdHelp, "/commands": cmdHelp,
	"/nodes":   cmdNodes,
	"/balance": cmdBalance,
}

var ownerCommands = map[string]tgCommand{
	"/dashboard": cmdDashboard, "/dash": cmdDashboard, "/stats": cmdDashboard,
	"/list": cmdUsers, "/users": cmdUsers,
	"/user": cmdUser,
	"/new":  cmdNewUser, "/create": cmdNewUser,
	"/invite": cmdInvite, "/activate": cmdInvite,
	"/revoke": cmdRevoke,
	"/rotate": cmdRotate,
	"/nodes":  cmdNodes, "/node": cmdNode,
	"/backup":   cmdBackup,
	"/backups":  cmdBackups,
	"/settings": cmdSettings,
	"/set":      cmdSet,
	"/top":      cmdTop,
	"/audit":    cmdAudit,
	"/extend":   cmdExtend,
}

func cmdStart(m *msgCtx) {
	db, token, chatID := m.db, m.token, m.chatID
	if strings.HasPrefix(m.arg, "manage_") {
		if !tgIsAdmin(db, chatID) {
			m.reply("⛔ Admin only.", retryKB())
			return
		}
		u, err := tgFindUser(db, strings.TrimPrefix(m.arg, "manage_"))
		if err != nil {
			m.reply("⚠️ User not found.", ownerMenuKB())
			return
		}
		m.reply("🛠 <b>Manage "+tgEsc(u.Name)+"</b>\n\n"+tgUserDetail(u), tgUserKeyboard(u))
		return
	}
	if m.arg != "" && tgIsAdmin(db, chatID) {
		m.reply("⛔ Admins cannot redeem customer activation links. Send the link to the customer from a non-admin Telegram account.", ownerMenuBackKB())
		return
	}
	if m.arg != "" {
		now := time.Now()
		cutoff := now.Add(-10 * time.Minute)
		activateAttempts.Range(func(k, v any) bool {
			if ts, ok := v.([]time.Time); ok {
				if len(ts) == 0 || ts[len(ts)-1].Before(cutoff) {
					activateAttempts.Delete(k)
				}
			}
			return true
		})
		var recent []time.Time
		if v, ok := activateAttempts.Load(chatID); ok {
			for _, t := range v.([]time.Time) {
				if t.After(cutoff) {
					recent = append(recent, t)
				}
			}
		}
		if len(recent) >= 5 {
			tgSend(token, chatID, "Too many activation attempts. Try again in 10 minutes.")
			return
		}
		ct := m.chatType
		if ct == "" {
			ct = "private"
		}
		if ct != "private" {
			tgSend(token, chatID, "Binding is available only in a private chat.")
			activateAttempts.Store(chatID, append(recent, now))
			return
		}
		activateAttempts.Store(chatID, append(recent, now))
		res, err := redeemActivation(context.Background(), db, m.arg, chatID, ct)
		if err != nil {
			switch err {
			case ErrActivationInvalid:
				m.reply("⚠️ That link is invalid or has already been used.\n\nAsk your operator for a fresh activation link.", retryKB())
			case ErrActivationInactive:
				m.reply("⚠️ Your account is inactive — contact your operator.", retryKB())
			case ErrActivationConflict:
				m.reply("⚠️ This link was already used.\n\nAsk your operator for a fresh activation link.", retryKB())
			default:
				m.reply("❌ Binding failed — try again, or open the panel.", retryKB())
			}
			return
		}
		if res.PriorChat != 0 && res.PriorChat != chatID {
			tgSend(token, res.PriorChat, "ℹ️ Your account was re-linked to a new Telegram chat.\nIf this was not you, contact a panel administrator.")
		}
		if u, err := userByUUID(db, res.UUID); err == nil {
			tgInlineActivations.Delete(u.ID)
		}
		m.reply("✅ <b>Linked!</b> "+res.StatusText+"\n\nTap below or send /ovpn to download your config.", userMenuKB())
		return
	}
	if tgIsAdmin(db, chatID) {
		m.reply(dashboardText(db)+"\n\n"+settingsText(db), ownerMenuKB())
		return
	}
	if u, err := userByChat(db, chatID); err == nil {
		link := subURL(db, u.SubToken)
		msg := "✅ <b>Welcome back, " + html.EscapeString(u.Name) + "!</b>\n\n" + statusText(u)
		if link != "" {
			msg += "\n\n🔗 Subscription:\n<code>" + link + "</code>"
		}
		m.reply(msg, userMenuKB())
		return
	}
	m.reply("👋 <b>Welcome!</b>\n\nSend <code>/start &lt;token&gt;</code> with your activation link from your operator.", retryKB())
}

func cmdMe(m *msgCtx) {
	db, chatID := m.db, m.chatID
	if u, err := userByChat(db, chatID); err == nil && u != nil {
		msg := "📊 <b>" + html.EscapeString(u.Name) + "</b>\n\n" + statusText(u)
		if link := subURL(db, u.SubToken); link != "" {
			msg += "\n\n🔗 <code>" + link + "</code>"
		}
		m.reply(msg, userMenuKB())
	} else {
		m.reply("⚠️ Not linked yet.\n\nAsk your operator for an activation link.", retryKB())
	}
}

func cmdSubscription(m *msgCtx) {
	db, chatID := m.db, m.chatID
	if u, err := userByChat(db, chatID); err == nil && u != nil {
		if link := subURL(db, u.SubToken); link != "" {
			m.reply("🔗 <b>Your subscription:</b>\n\n<code>"+link+"</code>\n\nTap to copy (long-press on mobile).", userMenuKB())
		} else {
			m.reply("⚠️ Subscription link unavailable. Open the panel instead.", userMenuKB())
		}
	} else {
		m.reply("⚠️ Not linked yet.\n\nAsk your operator for an activation link.", retryKB())
	}
}

func cmdOVPN(m *msgCtx) {
	db, token, chatID := m.db, m.token, m.chatID
	u, err := userByChat(db, chatID)
	if err != nil || u == nil {
		tgSend(token, chatID, "Not linked yet. Ask your operator for an activation link.")
		return
	}
	if u.IsActive == 0 {
		tgSend(token, chatID, "Your account is disabled — contact your operator.")
		return
	}
	if data := ovpnConfigForUser(db, u.UUID); data != nil {
		if TgSendDocumentExported(token, chatID, "config.ovpn", data, "Your OpenVPN config for "+u.Name) {
			return
		}
	}
	tgSend(token, chatID, "Open the panel subscription page for your config. Your account: "+html.EscapeString(u.Name))
}

func cmdNodes(m *msgCtx) {
	db, chatID := m.db, m.chatID
	isAdmin := tgIsAdmin(db, chatID)
	if !isAdmin {
		if u, err := userByChat(db, chatID); err != nil || u == nil {
			m.reply("👋 Send /start <token> to link your account.\n\nNeed help? Ask your operator.", retryKB())
			return
		}
	}
	backKB := singleBackKB("dash")
	if !isAdmin {
		backKB = singleBackKB("me")
	}
	var lines []string
	var kbd [][]map[string]any
	rows, err := db.Query(`SELECT id, name, status FROM Node ORDER BY id`)
	if err != nil {
		m.reply("❌ Could not fetch nodes.", backKB)
		return
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var name string
		var status sql.NullInt64
		if rows.Scan(&id, &name, &status) != nil {
			continue
		}
		st := "🟢 online"
		if !status.Valid || status.Int64 == 0 {
			st = "🔴 offline"
		}
		lines = append(lines, "• "+html.EscapeString(name)+" — "+st)
		if isAdmin {
			kbd = append(kbd, []map[string]any{{"text": "🖥 " + name, "callback_data": "n:show:" + strconv.FormatInt(id, 10)}})
		}
	}
	if err := rows.Err(); err != nil {
		m.reply("❌ Could not fetch nodes.", backKB)
		return
	}
	if len(lines) == 0 {
		m.reply("ℹ️ No nodes configured.", backKB)
		return
	}
	back := "dash"
	if !isAdmin {
		back = "me"
	}
	kbd = append(kbd, []map[string]any{{"text": "⬅️ Back", "callback_data": back}})
	m.reply("🖥 <b>Nodes</b>\n\n"+strings.Join(lines, "\n"), map[string]any{"inline_keyboard": kbd})
}

func cmdBalance(m *msgCtx) {
	db, chatID := m.db, m.chatID
	u, err := userByChat(db, chatID)
	if err != nil || u == nil {
		m.reply("⚠️ Not linked yet.\n\nAsk your operator for an activation link.", retryKB())
		return
	}
	used := u.Used.Int64
	var total int64
	if u.Total.Valid {
		total = u.Total.Int64
	}
	exp := "—"
	if u.Expiry.Valid && u.Expiry.String != "" {
		exp = formatDate(u.Expiry.String)
	}
	if total <= 0 {
		m.reply("💾 <b>Balance</b>\n\nUsed "+formatBytes(used)+" / unlimited\nExpires "+exp, userMenuKB())
		return
	}
	remaining := total - used
	if remaining < 0 {
		remaining = 0
	}
	pct := float64(used) / float64(total) * 100
	m.reply("💾 <b>Balance</b>\n\nUsed "+formatBytes(used)+" / "+formatBytes(total)+" ("+fmt.Sprintf("%.0f", pct)+"%%)\nRemaining "+formatBytes(remaining)+"\nExpires "+exp, userMenuKB())
}

func cmdExtend(m *msgCtx) {
	db := m.db
	arg := m.arg
	fields := strings.Fields(arg)
	if len(fields) < 2 {
		m.reply("✏️ <b>Usage:</b> <code>/extend &lt;user&gt; &lt;days&gt; [gb]</code>\n\nExample: <code>/extend alice 30 10</code>", ownerMenuKB())
		return
	}
	days, err := strconv.Atoi(fields[1])
	if err != nil || days <= 0 || days > 3650 {
		m.reply("⚠️ Days must be a number 1..3650.", ownerMenuKB())
		return
	}
	u, err := userByUUID(db, fields[0])
	if err != nil {
		var uuid string
		err2 := db.QueryRow(`SELECT uuid FROM User WHERE LOWER(name) = LOWER(?)`, fields[0]).Scan(&uuid)
		if err2 != nil {
			m.reply("⚠️ Unknown user: "+fields[0], ownerMenuKB())
			return
		}
		var uerr error
		u, uerr = userByUUID(db, uuid)
		if uerr != nil {
			m.reply("⚠️ Unknown user: "+fields[0], ownerMenuKB())
			return
		}
	}
	var gb float64
	if len(fields) >= 3 {
		gb, err = strconv.ParseFloat(fields[2], 64)
		if err != nil || math.IsNaN(gb) || math.IsInf(gb, 0) || gb < 0 || gb > 10240 {
			m.reply("⚠️ GB must be a number 0..10240.", ownerMenuKB())
			return
		}
	}
	newExpiry := time.Now().UTC().AddDate(0, 0, days)
	if u.Expiry.Valid && u.Expiry.String != "" {
		if cur, err := time.Parse("2006-01-02", u.Expiry.String); err == nil && cur.After(time.Now()) {
			newExpiry = cur.AddDate(0, 0, days)
		}
	}
	expiryStr := newExpiry.Format("2006-01-02")
	var execErr error
	if len(fields) >= 3 {
		addBytes := int64(gb * 1024 * 1024 * 1024)
		_, execErr = db.Exec(`UPDATE User SET expiry_date = ?, total = CASE WHEN total IS NULL THEN NULL ELSE total + ? END WHERE uuid = ?`, expiryStr, addBytes, u.UUID)
	} else {
		_, execErr = db.Exec(`UPDATE User SET expiry_date = ? WHERE uuid = ?`, expiryStr, u.UUID)
	}
	if execErr != nil {
		m.reply("❌ Could not extend this user.", ownerMenuKB())
		return
	}
	audit.Record(db, "telegram-bot", "User.Extend", "info", "Extended via Telegram.", map[string]any{"target": u.Name, "days": days, "gb": gb})
	m.reply("✅ Extended <b>"+html.EscapeString(u.Name)+"</b>\n\nExpires "+expiryStr+func() string {
		if len(fields) >= 3 {
			return "\n+ " + fields[2] + " GB"
		}
		return ""
	}(), ownerMenuKB())
}

// TgHandleTextWithType handles one message with explicit chat type.
func TgHandleTextWithType(db *sql.DB, token string, ownerID int64, chatID int64, text, chatType string, messageID ...int) {
	mid := 0
	if len(messageID) > 0 {
		mid = messageID[0]
	}
	txt := strings.TrimSpace(text)
	parts := strings.Fields(txt)
	if len(parts) == 0 {
		return
	}
	cmd, arg := parts[0], ""
	if i := strings.Index(cmd, "@"); i > 0 {
		cmd = cmd[:i]
	}
	if len(parts) > 1 {
		arg = strings.Join(parts[1:], " ")
	}
	m := &msgCtx{db: db, token: token, ownerID: ownerID, chatID: chatID, arg: arg, chatType: chatType, messageID: mid}
	if cmd == "/start" || cmd == "/start@bot" {
		cmdStart(m)
		return
	}
	if fn, ok := tgCommands[cmd]; ok {
		fn(m)
		return
	}
	if !tgIsAdmin(db, chatID) {
		if u, err := userByChat(db, chatID); err == nil && u != nil {
			m.reply("ℹ️ Unknown command.\n\nUse the buttons below or send /help.", userMenuKB())
		} else {
			m.reply("👋 Send /start &lt;token&gt; to link your account.\n\nNeed help? Ask your operator.", retryKB())
		}
		return
	}
	if fn, ok := ownerCommands[cmd]; ok {
		fn(m)
		return
	}
	m.reply("ℹ️ Unknown command.\n\nTap below or send /help.", ownerMenuKB())
}

// tgPollOnce fetches one batch of updates and handles them. Returns the
// number of updates handled.
func isBusy(err error) bool {
	var e *sqlite.Error
	if errors.As(err, &e) {
		return e.Code() == 5
	}
	return false
}

// RedeemResult carries the committed binding details for post-commit notifications.
type RedeemResult struct {
	UUID       string
	Name       string
	PriorChat  int64
	NewChat    int64
	StatusText string
}

func redeemActivation(ctx context.Context, db *sql.DB, token string, chatID int64, chatType string) (RedeemResult, error) {
	// private-chat gate
	if chatType != "private" {
		return RedeemResult{}, ErrActivationNotPrivate
	}
	// decode + hash activation token (SHA-256 of original 32 bytes)
	raw, err := hex.DecodeString(token)
	if err != nil || len(raw) != 32 {
		return RedeemResult{}, ErrActivationInvalid
	}
	hash := sha256.Sum256(raw)
	hashHex := hex.EncodeToString(hash[:])

	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()

	conn, err := db.Conn(ctx)
	if err != nil {
		return RedeemResult{}, err
	}

	var committed bool
	var contaminated bool
	var txOpen bool
	var result RedeemResult

	defer func() {
		if !committed {
			if txOpen {
				cleanupCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				if _, err := conn.ExecContext(cleanupCtx, `ROLLBACK`); err != nil {
					if rerr := conn.Raw(func(driverConn any) error {
						return driver.ErrBadConn
					}); rerr != nil {
						log.Printf("telegram: mark connection bad: %v", rerr)
					}
				}
				txOpen = false
			}
		}
		if contaminated {
			_ = conn.Close()
		} else {
			_ = conn.Close()
		}
	}()

	for attempt := 0; attempt < 2; attempt++ {
		if _, err := conn.ExecContext(ctx, `BEGIN IMMEDIATE`); err != nil {
			if isBusy(err) {
				timer := time.NewTimer(50 * time.Millisecond)
				select {
				case <-timer.C:
				case <-ctx.Done():
					timer.Stop()
					return RedeemResult{}, ctx.Err()
				}
				timer.Stop()
				continue
			}
			contaminated = true
			return RedeemResult{}, err
		}
		txOpen = true

		var uuid, name string
		var priorChat sql.NullInt64
		var isActive int64
		var total, used sql.NullInt64
		var expiry sql.NullString
		err := conn.QueryRowContext(ctx,
			`SELECT uuid, name, telegram_chat_id, is_active, total, used, expiry_date
			 FROM User
			 WHERE activation_token_hash = ?`,
			hashHex).Scan(&uuid, &name, &priorChat, &isActive, &total, &used, &expiry)
		if err == sql.ErrNoRows {
			_, _ = conn.ExecContext(ctx, `ROLLBACK`)
			txOpen = false
			return RedeemResult{}, ErrActivationInvalid
		}
		if err != nil {
			_, _ = conn.ExecContext(ctx, `ROLLBACK`)
			txOpen = false
			contaminated = true
			return RedeemResult{}, err
		}
		if isActive == 0 {
			_, _ = conn.ExecContext(ctx, `ROLLBACK`)
			txOpen = false
			return RedeemResult{}, ErrActivationInactive
		}

		res, err := conn.ExecContext(ctx,
			`UPDATE User
			 SET telegram_chat_id = ?,
			     activation_token_hash = NULL,
			     activation_token_expires_at = NULL
			 WHERE activation_token_hash = ?
			   AND is_active = 1`,
			chatID, hashHex)
		if err != nil {
			_, _ = conn.ExecContext(ctx, `ROLLBACK`)
			txOpen = false
			contaminated = true
			return RedeemResult{}, err
		}
		n, err := res.RowsAffected()
		if err != nil {
			_, _ = conn.ExecContext(ctx, `ROLLBACK`)
			txOpen = false
			contaminated = true
			return RedeemResult{}, err
		}
		if n != 1 {
			_, _ = conn.ExecContext(ctx, `ROLLBACK`)
			txOpen = false
			return RedeemResult{}, ErrActivationConflict
		}

		if _, err := conn.ExecContext(ctx, `COMMIT`); err != nil {
			rerr, _ := conn.ExecContext(ctx, `ROLLBACK`)
			txOpen = false
			if rerr != nil {
				contaminated = true
				if err := conn.Raw(func(driverConn any) error {
					return driver.ErrBadConn
				}); err != nil {
					log.Printf("telegram: mark connection bad: %v", err)
				}
			}
			if isBusy(err) && rerr == nil {
				timer := time.NewTimer(50 * time.Millisecond)
				select {
				case <-timer.C:
				case <-ctx.Done():
					timer.Stop()
					return RedeemResult{}, ctx.Err()
				}
				timer.Stop()
				continue
			}
			return RedeemResult{}, err
		}
		txOpen = false
		committed = true

		result = RedeemResult{
			UUID:       uuid,
			Name:       name,
			PriorChat:  0,
			NewChat:    chatID,
			StatusText: statusText(&tgUser{UUID: uuid, Name: name, IsActive: isActive, Total: total, Used: used, Expiry: expiry}),
		}
		if priorChat.Valid {
			result.PriorChat = priorChat.Int64
		}
		// Read once more outside the binding transaction so the welcome text
		// reflects the current counters even if a traffic pass just landed.
		if fresh, err := userByUUID(db, uuid); err == nil {
			result.StatusText = statusText(fresh)
		}
		break
	}

	if !committed {
		return RedeemResult{}, ErrActivationExhausted
	}

	return result, nil
}

// tgMutationCommands have side effects; an edited message must never re-apply
// them (editing "/extend ..." would otherwise add the days again).
var tgMutationCommands = map[string]bool{
	"/new": true, "/create": true, "/invite": true, "/activate": true,
	"/revoke": true, "/rotate": true, "/extend": true, "/set": true, "/backup": true,
}

// tgHandleEditedText routes edited messages: read-only commands pass through,
// mutation commands are refused instead of re-executed.
func tgHandleEditedText(db *sql.DB, token string, ownerID, chatID int64, text, chatType string) {
	cmd, _, _ := strings.Cut(strings.TrimSpace(text), " ")
	if i := strings.Index(cmd, "@"); i > 0 {
		cmd = cmd[:i]
	}
	if tgMutationCommands[cmd] {
		tgSend(token, chatID, "ℹ️ Edited action commands are ignored — send it as a new message.")
		return
	}
	TgHandleTextWithType(db, token, ownerID, chatID, text, chatType)
}

func tgPollOnceCtx(ctx context.Context, db *sql.DB, token string, ownerID int64) int {
	offset := tgLastUpdate(db) + 1
	u := fmt.Sprintf("%s/bot%s/getUpdates", telegramAPIBase, token)
	q := url.Values{}
	q.Set("offset", strconv.FormatInt(offset, 10))
	q.Set("timeout", "50")
	reqURL := u + "?" + q.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
	if err != nil {
		return 0
	}
	resp, err := telegramClient.Do(req)
	if err != nil {
		return 0
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0
	}
	var out tgPollResult
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return 0
	}
	handled := 0
	for _, up := range out.Result {
		if up.InlineQuery != nil {
			TgHandleInlineQuery(db, token, ownerID, up.InlineQuery)
		} else if up.CallbackQuery != nil {
			var chatID int64
			var messageID int
			if up.CallbackQuery.Message != nil && up.CallbackQuery.Message.Chat != nil {
				chatID = up.CallbackQuery.Message.Chat.ID
				messageID = up.CallbackQuery.Message.MessageID
			}
			var senderID int64
			if up.CallbackQuery.From != nil {
				senderID = up.CallbackQuery.From.ID
			}
			TgHandleCallbackQuery(db, token, ownerID, chatID, senderID, up.CallbackQuery.Data, up.CallbackQuery.ID, messageID)
		} else if up.EditedMessage != nil && up.EditedMessage.Chat != nil {
			tgHandleEditedText(db, token, ownerID, up.EditedMessage.Chat.ID, up.EditedMessage.Text, up.EditedMessage.Chat.Type)
		} else if up.Message != nil && up.Message.Chat != nil {
			TgHandleTextWithType(db, token, ownerID, up.Message.Chat.ID, up.Message.Text, up.Message.Chat.Type)
		}
		if int64(up.UpdateID) > tgLastUpdate(db) {
			tgSetLastUpdate(db, int64(up.UpdateID))
		}
		handled++
	}
	return handled
}

var tgExtDaysSeen sync.Map // "chatID|data" -> time.Time of last applied extend tap

// tgMarkExtDays reports the first application of an ext:days tap; rapid
// repeats (double-tap before the keyboard edit lands) are refused so the
// days never apply twice.
func tgMarkExtDays(chatID int64, data string) bool {
	key := strconv.FormatInt(chatID, 10) + "|" + data
	now := time.Now()
	tgExtDaysSeen.Range(func(k, v any) bool {
		if ts, ok := v.(time.Time); ok && now.Sub(ts) >= 10*time.Second {
			tgExtDaysSeen.Delete(k)
		}
		return true
	})
	if v, ok := tgExtDaysSeen.Load(key); ok {
		if ts, ok2 := v.(time.Time); ok2 && now.Sub(ts) < 10*time.Second {
			return false
		}
	}
	tgExtDaysSeen.Store(key, now)
	return true
}

func TgHandleCallbackQuery(db *sql.DB, token string, ownerID, chatID, fromID int64, data, callbackID string, messageID ...int) {
	mid := 0
	if len(messageID) > 0 {
		mid = messageID[0]
	}
	if tgHandleAdminCallback(db, token, ownerID, chatID, fromID, callbackID, data, mid) {
		return
	}
	tgAnswerCallback(token, callbackID, "")
	m := &msgCtx{db: db, token: token, ownerID: ownerID, chatID: chatID, messageID: mid}
	if strings.HasPrefix(data, "ext:") && !tgIsAdmin(db, chatID) {
		return
	}
	// Guided extend: tapping a user row shows day shortcuts.
	// ext:days: must not match here — it is handled below.
	if strings.HasPrefix(data, "ext:") && !strings.HasPrefix(data, "ext:days:") {
		uuid := strings.TrimPrefix(data, "ext:")
		u, err := userByUUID(db, uuid)
		if err != nil {
			m.reply("⚠️ User not found.", ownerMenuKB())
			return
		}
		kbd := map[string]any{"inline_keyboard": [][]map[string]any{
			{{"text": "+7 days", "callback_data": "ext:days:" + uuid + ":7"}, {"text": "+30 days", "callback_data": "ext:days:" + uuid + ":30"}},
			{{"text": "+90 days", "callback_data": "ext:days:" + uuid + ":90"}, {"text": "Cancel", "callback_data": "list"}},
		}}
		m.reply("✏️ <b>Extend "+html.EscapeString(u.Name)+"</b>\n\nChoose duration:", kbd)
		return
	}
	if strings.HasPrefix(data, "ext:days:") {
		parts := strings.Split(data, ":")
		if len(parts) != 4 {
			return
		}
		u, err := userByUUID(db, parts[2])
		if err != nil {
			m.reply("⚠️ User not found.", ownerMenuKB())
			return
		}
		if !tgMarkExtDays(chatID, data) {
			m.reply("ℹ️ Already applied.", ownerMenuKB())
			return
		}
		days, _ := strconv.Atoi(parts[3])
		newExpiry := time.Now().UTC().AddDate(0, 0, days)
		if u.Expiry.Valid && u.Expiry.String != "" {
			if cur, err := time.Parse("2006-01-02", u.Expiry.String); err == nil && cur.After(time.Now()) {
				newExpiry = cur.AddDate(0, 0, days)
			}
		}
		expiryStr := newExpiry.Format("2006-01-02")
		if _, err := db.Exec(`UPDATE User SET expiry_date = ? WHERE uuid = ?`, expiryStr, u.UUID); err != nil {
			m.reply("❌ Could not extend this user.", ownerMenuKB())
			return
		}
		audit.Record(db, "telegram-bot", "User.Extend", "info", "Extended via Telegram.", map[string]any{"target": u.Name, "days": days})
		m.reply("✅ Extended <b>"+html.EscapeString(u.Name)+"</b>\n\nExpires "+expiryStr, ownerMenuKB())
		return
	}
	var cmdText string
	switch data {
	case "me":
		cmdText = "/me"
	case "ovpn":
		cmdText = "/ovpn"
	case "sub":
		cmdText = "/subscription"
	case "nodes":
		cmdText = "/nodes"
	case "list":
		cmdText = "/list"
	case "balance":
		cmdText = "/balance"
	case "help":
		cmdText = "/help"
	case "extend_help":
		cmdText = "/help"
	case "settings":
		cmdText = "/settings"
	case "top":
		cmdText = "/top"
	case "backups":
		cmdText = "/backups"
	case "audit":
		cmdText = "/audit"
	case "retry":
		cmdText = "/start"
	default:
		return
	}
	TgHandleTextWithType(db, token, ownerID, chatID, cmdText, "private", mid)
}

var lastCommandsToken string

func tgSetMyCommands(token string, admins map[int64]bool) {
	ids := make([]int64, 0, len(admins))
	for id := range admins {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	parts := make([]string, 0, len(ids))
	for _, id := range ids {
		parts = append(parts, strconv.FormatInt(id, 10))
	}
	key := token + ":" + strings.Join(parts, ",")
	if token == "" || key == lastCommandsToken {
		return
	}
	user := []map[string]string{
		{"command": "start", "description": "Start / link account"},
		{"command": "me", "description": "Status & subscription"},
		{"command": "ovpn", "description": "Download config"},
		{"command": "subscription", "description": "Copy subscription link"},
		{"command": "nodes", "description": "Node status"},
		{"command": "balance", "description": "Quota details"},
		{"command": "help", "description": "All commands"},
	}
	owner := append(append([]map[string]string{}, user...),
		map[string]string{"command": "dashboard", "description": "Dashboard"},
		map[string]string{"command": "users", "description": "User list"},
		map[string]string{"command": "new", "description": "Create a user"},
		map[string]string{"command": "invite", "description": "Create activation link"},
		map[string]string{"command": "backup", "description": "Create a backup"},
		map[string]string{"command": "backups", "description": "List backups"},
		map[string]string{"command": "audit", "description": "Recent audit log"},
		map[string]string{"command": "settings", "description": "Panel settings"},
		map[string]string{"command": "top", "description": "Top users by traffic"},
	)
	tgPost(token, "setMyCommands", map[string]any{"commands": user})
	for _, id := range ids {
		tgPost(token, "setMyCommands", map[string]any{"commands": owner, "scope": map[string]any{"type": "chat", "chat_id": id}})
	}
	lastCommandsToken = key
}

var botDisabledCheckInterval = 30 * time.Second

func tgBotLoop(getDB func() *sql.DB, ctx context.Context, changed <-chan struct{}) {
	db := getDB()
	token, ownerID, ok := tgBotToken(db)
	for {
		if !ok {
			select {
			case <-ctx.Done():
				return
			case <-changed:
				db = getDB()
				token, ownerID, ok = tgBotToken(db)
				if !ok {
					continue
				}
			case <-time.After(botDisabledCheckInterval):
				db = getDB()
				token, ownerID, ok = tgBotToken(db)
				if !ok {
					continue
				}
			}
			tgSetMyCommands(token, tgAdminIDs(db))
		}
		for {
			db = getDB()
			tgPollOnceCtx(ctx, db, token, ownerID)
			select {
			case <-ctx.Done():
				return
			case <-changed:
				db = getDB()
				token, ownerID, ok = tgBotToken(db)
			default:
			}
			if !ok {
				break
			}
		}
	}
}

func StartTelegramBot(getDB func() *sql.DB) {
	telegramBotOnce.Do(func() {
		go func() {
			defer func() { _ = recover() }()
			tgBotLoop(getDB, context.Background(), BotSettingsChanged)
		}()
	})
}
