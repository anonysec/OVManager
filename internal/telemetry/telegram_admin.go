// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

package telemetry

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/anonysec/OVManager/internal/audit"
	"github.com/anonysec/OVManager/internal/node"
	"github.com/google/uuid"
)

// Hooks let the panel supply operations that need its package (delete keeps
// undo/node semantics; backup keeps the panel's verified snapshot path).
type TgBackupInfo struct {
	Name     string
	Size     int64
	Modified float64
}

var (
	TgAdminDeleteUser  func(db *sql.DB, userID int64) error
	TgAdminBackup      func() (string, error)
	TgAdminListBackups func() ([]TgBackupInfo, error)
)

var botUsernameCache sync.Map // token -> username

// tgBotUsername resolves the bot username once so invite links are tappable.
func tgBotUsername(token string) string {
	if v, ok := botUsernameCache.Load(token); ok {
		return v.(string)
	}
	req, err := http.NewRequest(http.MethodGet, telegramAPIBase+"/bot"+token+"/getMe", nil)
	if err != nil {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	resp, err := telegramClient.Do(req.WithContext(ctx))
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	var out struct {
		Ok     bool `json:"ok"`
		Result struct {
			Username string `json:"username"`
		} `json:"result"`
	}
	if resp.StatusCode != http.StatusOK || json.NewDecoder(resp.Body).Decode(&out) != nil || !out.Ok {
		return ""
	}
	botUsernameCache.Store(token, out.Result.Username)
	return out.Result.Username
}

// BotUsername is the bot's @username, used to build activation links in the panel.
func BotUsername(token string) string { return tgBotUsername(token) }

func tgEsc(s string) string { return html.EscapeString(s) }

func tgFindUser(db *sql.DB, q string) (*tgUser, error) {
	q = strings.TrimSpace(q)
	if q == "" {
		return nil, sql.ErrNoRows
	}
	u := &tgUser{}
	err := db.QueryRow(`SELECT id, uuid, COALESCE(sub_token,''), name, total, used, expiry_date, is_active, max_logins, telegram_chat_id
		FROM User WHERE LOWER(uuid) = LOWER(?) OR LOWER(name) = LOWER(?) ORDER BY id LIMIT 1`, q, q).
		Scan(&u.ID, &u.UUID, &u.SubToken, &u.Name, &u.Total, &u.Used, &u.Expiry, &u.IsActive, &u.MaxLogins, &u.ChatID)
	if err != nil {
		return nil, err
	}
	return u, nil
}

func tgUserDetail(u *tgUser) string {
	status := "active"
	if u.IsActive == 0 {
		status = "disabled"
	}
	expiry := "—"
	if u.Expiry.Valid && u.Expiry.String != "" {
		expiry = formatDate(u.Expiry.String)
	}
	total := "∞"
	if u.Total.Valid && u.Total.Int64 > 0 {
		total = formatBytes(u.Total.Int64)
	}
	linked := "no"
	if u.ChatID.Valid && u.ChatID.Int64 != 0 {
		linked = "yes"
	}
	return fmt.Sprintf("👤 <b>%s</b>\nID: <code>%d</code>\nUUID: <code>%s</code>\nStatus: %s\nUsed: %s / %s\nExpires: %s\nTelegram: %s",
		tgEsc(u.Name), u.ID, tgEsc(u.UUID), status, formatBytes(u.Used.Int64), total, expiry, linked)
}

func tgUserKeyboard(u *tgUser) any {
	toggle := "🟢 Enable"
	if u.IsActive != 0 {
		toggle = "🔴 Disable"
	}
	return map[string]any{"inline_keyboard": [][]map[string]any{
		{{"text": toggle, "callback_data": "u:toggle:" + u.UUID}, {"text": "♻️ Reset usage", "callback_data": "u:reset:" + u.UUID}},
		{{"text": "🔌 Kick sessions", "callback_data": "u:kick:" + u.UUID}, {"text": "✏️ Extend", "callback_data": "ext:" + u.UUID}},
		{{"text": "🔑 Invite", "callback_data": "u:invite:" + u.UUID}, {"text": "🔄 Rotate sub", "callback_data": "u:rot:" + u.UUID}},
		{{"text": "🗑 Delete", "callback_data": "u:del:" + u.UUID}, {"text": "⬅️ Users", "callback_data": "users:0"}},
	}}
}

func cmdDashboard(m *msgCtx) {
	m.reply(dashboardText(m.db), ownerMenuKB())
}

func dashboardText(db *sql.DB) string {
	var users, active, expired int
	var used int64
	if err := db.QueryRow(`SELECT COUNT(*), COALESCE(SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN expiry_date IS NOT NULL AND expiry_date <> '' AND expiry_date < date('now') THEN 1 ELSE 0 END),0),
		COALESCE(SUM(used),0) FROM User`).Scan(&users, &active, &expired, &used); err != nil {
		log.Printf("telegram: dashboard users: %v", err)
	}
	var nodes, online int
	if err := db.QueryRow(`SELECT COUNT(*), COALESCE(SUM(CASE WHEN status = 1 THEN 1 ELSE 0 END),0) FROM Node`).Scan(&nodes, &online); err != nil {
		log.Printf("telegram: dashboard nodes: %v", err)
	}
	var lastBackup sql.NullString
	if err := db.QueryRow(`SELECT backup_last_success_day FROM Setting LIMIT 1`).Scan(&lastBackup); err != nil && err != sql.ErrNoRows {
		log.Printf("telegram: dashboard backup: %v", err)
	}
	backup := "—"
	if lastBackup.Valid && lastBackup.String != "" {
		backup = formatDate(lastBackup.String)
	}
	return fmt.Sprintf("📊 <b>Dashboard</b>\n\n👥 Users: %d (%d active, %d expired)\n📦 Traffic counted: %s\n🖥 Nodes: %d (%d enabled)\n💾 Last backup: %s",
		users, active, expired, formatBytes(used), nodes, online, backup)
}

func cmdUsers(m *msgCtx) {
	db := m.db
	const pageSize = 20
	offset := 0
	query := strings.TrimSpace(m.arg)
	if query != "" && !strings.ContainsAny(query, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ@_-.") {
		if n, err := strconv.Atoi(query); err == nil && n >= 0 {
			offset = n
			query = ""
		}
	}
	where := ``
	args := []any{}
	if query != "" {
		where = `WHERE LOWER(name) LIKE LOWER(?) OR LOWER(uuid) LIKE LOWER(?)`
		args = append(args, "%"+query+"%", "%"+query+"%")
	}
	var total int
	if err := db.QueryRow(`SELECT COUNT(*) FROM User `+where, args...).Scan(&total); err != nil {
		log.Printf("telegram: count users: %v", err)
	}
	args = append(args, pageSize, offset)
	rows, err := db.Query(`SELECT uuid, name, is_active, expiry_date, used, total FROM User `+where+` ORDER BY id LIMIT ? OFFSET ?`, args...)
	if err != nil {
		m.reply("❌ Could not list users.", ownerMenuBackKB())
		return
	}
	defer rows.Close()
	var lines []string
	var kbd [][]map[string]any
	count := 0
	for rows.Next() {
		var uuid, name, expiry sql.NullString
		var active int64
		var used int64
		var quotaTotal sql.NullInt64
		if rows.Scan(&uuid, &name, &active, &expiry, &used, &quotaTotal) != nil {
			continue
		}
		count++
		state := "🟢"
		if active == 0 {
			state = "🔴"
		}
		exp := "—"
		if expiry.Valid && expiry.String != "" {
			exp = formatDate(expiry.String)
		}
		quota := "∞"
		if quotaTotal.Valid && quotaTotal.Int64 > 0 {
			quota = formatBytes(quotaTotal.Int64)
		}
		lines = append(lines, fmt.Sprintf("%s %s · %s · %s/%s", state, tgEsc(name.String), exp, formatBytes(used), quota))
		if uuid.Valid {
			kbd = append(kbd, []map[string]any{{"text": state + " " + name.String, "callback_data": "u:" + uuid.String}})
		}
	}
	if len(lines) == 0 {
		kbd = append(kbd, []map[string]any{{"text": "⬅️ Back", "callback_data": "dash"}})
		m.reply("ℹ️ No users found.", map[string]any{"inline_keyboard": kbd})
		return
	}
	page := offset/pageSize + 1
	pages := (total + pageSize - 1) / pageSize
	if pages < 1 {
		pages = 1
	}
	if query == "" && offset+count < total {
		kbd = append(kbd, []map[string]any{{"text": "➡️ Next page", "callback_data": "users:" + strconv.Itoa(offset+pageSize)}})
	}
	if query == "" && offset > 0 {
		kbd = append(kbd, []map[string]any{{"text": "⬅️ Previous", "callback_data": "users:" + strconv.Itoa(max(0, offset-pageSize))}})
	}
	kbd = append(kbd, []map[string]any{{"text": "⬅️ Back", "callback_data": "dash"}})
	header := fmt.Sprintf("📋 <b>Users</b> · page %d/%d · %d total", page, pages, total)
	if query != "" {
		header = fmt.Sprintf("📋 <b>Users</b> · search %q · %d found", query, total)
	}
	m.reply(header+"\n\n"+strings.Join(lines, "\n"), map[string]any{"inline_keyboard": kbd})
}

func cmdUser(m *msgCtx) {
	u, err := tgFindUser(m.db, m.arg)
	if err != nil {
		m.reply("⚠️ User not found. Use /users.", singleBackKB("users:0"))
		return
	}
	m.reply(tgUserDetail(u), tgUserKeyboard(u))
}

func tgNewSubToken() string {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return ""
	}
	return hex.EncodeToString(raw)
}

func cmdNewUser(m *msgCtx) {
	db := m.db
	fields := strings.Fields(m.arg)
	if len(fields) == 0 {
		m.reply("➕ <b>New user</b>\n\nUsage: <code>/new &lt;name&gt; [days] [gb]</code>\nExample: <code>/new alice 30 100</code>", ownerMenuBackKB())
		return
	}
	name := strings.ReplaceAll(fields[0], " ", "_")
	if len([]rune(name)) < 3 || len([]rune(name)) > 64 {
		m.reply("⚠️ Name must be 3..64 characters.", ownerMenuBackKB())
		return
	}
	days := 30
	if len(fields) > 1 {
		if n, err := strconv.Atoi(fields[1]); err == nil && n > 0 && n <= 3650 {
			days = n
		} else {
			m.reply("⚠️ Days must be 1..3650.", ownerMenuBackKB())
			return
		}
	}
	gb := 100.0
	if len(fields) > 2 {
		if n, err := strconv.ParseFloat(fields[2], 64); err == nil && n >= 0 && n <= 10240 {
			gb = n
		} else {
			m.reply("⚠️ GB must be 0..10240.", ownerMenuBackKB())
			return
		}
	}
	var exists int
	_ = db.QueryRow(`SELECT COUNT(*) FROM User WHERE name = ?`, name).Scan(&exists)
	if exists > 0 {
		m.reply("⚠️ User name already exists.", ownerMenuBackKB())
		return
	}
	sub := tgNewSubToken()
	expiry := time.Now().UTC().AddDate(0, 0, days).Format("2006-01-02")
	var total any
	if gb > 0 {
		total = int64(gb * 1024 * 1024 * 1024)
	}
	res, err := db.Exec(`INSERT INTO User (uuid, sub_token, name, total, used, last_node_usage, node_usage, max_logins, expiry_date, is_active)
		VALUES (?, ?, ?, ?, 0, 0, '{}', 1, ?, 1)`, uuid.NewString(), sub, name, total, expiry)
	if err != nil {
		m.reply("❌ Could not create user.", ownerMenuBackKB())
		return
	}
	id, _ := res.LastInsertId()
	audit.Record(db, "telegram-bot", "User.Create", "info", "User created via Telegram.", map[string]any{"target": name})
	node.SyncUserPolicy(db, id, time.Now())
	u, _ := tgFindUser(db, name)
	msg := "✅ User <b>" + tgEsc(name) + "</b> created.\nExpires " + expiry
	if gb > 0 {
		msg += " · " + formatBytes(int64(gb*1024*1024*1024))
	} else {
		msg += " · unlimited"
	}
	if u != nil {
		msg += "\n\n" + tgUserDetail(u)
		if raw, err := tgIssueActivation(db, u); err == nil {
			msg += "\n\n🔑 Invite: " + tgActivationLink(m.token, raw)
		}
	}
	m.reply(msg, ownerMenuBackKB())
}

func tgIssueActivation(db *sql.DB, u *tgUser) (string, error) {
	tgInlineActivations.Delete(u.ID)
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	tokenHex := hex.EncodeToString(raw)
	hash := sha256.Sum256(raw)
	if _, err := db.Exec(`UPDATE User SET activation_token_hash = ?, activation_token_expires_at = NULL WHERE id = ?`,
		hex.EncodeToString(hash[:]), u.ID); err != nil {
		return "", err
	}
	audit.Record(db, "telegram-bot", "User.ActivationIssue", "info", "Activation token issued via Telegram.",
		map[string]any{"target": u.Name})
	return tokenHex, nil
}

func tgActivationLink(botToken, tokenHex string) string {
	if username := tgBotUsername(botToken); username != "" {
		return "https://t.me/" + username + "?start=" + tokenHex
	}
	return "/start " + tokenHex
}

func cmdInvite(m *msgCtx) {
	fields := strings.Fields(m.arg)
	if len(fields) == 0 {
		m.reply("⚠️ Usage: <code>/invite &lt;user&gt;</code>", ownerMenuBackKB())
		return
	}
	u, err := tgFindUser(m.db, fields[0])
	if err != nil {
		m.reply("⚠️ Usage: <code>/invite &lt;user&gt;</code>", ownerMenuBackKB())
		return
	}
	raw, err := tgIssueActivation(m.db, u)
	if err != nil {
		m.reply("❌ Could not issue an invite.", ownerMenuBackKB())
		return
	}
	m.reply("🔑 <b>Invite for "+tgEsc(u.Name)+"</b>\n\n"+tgActivationLink(m.token, raw)+"\n\nOne-time link. It stays valid until used, revoked, or replaced. Show it once.", ownerMenuBackKB())
}

func cmdRevoke(m *msgCtx) {
	u, err := tgFindUser(m.db, m.arg)
	if err != nil {
		m.reply("⚠️ Usage: <code>/revoke &lt;user&gt;</code>", ownerMenuBackKB())
		return
	}
	res, err := m.db.Exec(`UPDATE User SET activation_token_hash = NULL, activation_token_expires_at = NULL WHERE id = ?`, u.ID)
	if err != nil {
		m.reply("❌ Could not revoke the activation link.", ownerMenuBackKB())
		return
	}
	tgInlineActivations.Delete(u.ID)
	n, _ := res.RowsAffected()
	audit.Record(m.db, "telegram-bot", "User.ActivationRevoke", "warning", "Activation token revoked via Telegram.", map[string]any{"target": u.Name})
	if n == 0 {
		m.reply("ℹ️ No activation link was active for <b>"+tgEsc(u.Name)+"</b>.", ownerMenuBackKB())
		return
	}
	m.reply("🗑 Activation link revoked for <b>"+tgEsc(u.Name)+"</b>.", ownerMenuBackKB())
}

func cmdRotate(m *msgCtx) {
	u, err := tgFindUser(m.db, m.arg)
	if err != nil {
		m.reply("⚠️ Usage: <code>/rotate &lt;user&gt;</code>", ownerMenuBackKB())
		return
	}
	tokenHex := tgNewSubToken()
	if tokenHex == "" {
		m.reply("❌ Could not rotate the token.", ownerMenuBackKB())
		return
	}
	if _, err := m.db.Exec(`UPDATE User SET sub_token = ? WHERE id = ?`, tokenHex, u.ID); err != nil {
		m.reply("❌ Could not rotate the token.", ownerMenuBackKB())
		return
	}
	audit.Record(m.db, "telegram-bot", "User.RotateSubscription", "info", "Subscription token rotated via Telegram.", map[string]any{"target": u.Name})
	link := subURL(m.db, tokenHex)
	m.reply("🔄 Rotated subscription token for <b>"+tgEsc(u.Name)+"</b>.\n\n"+link, ownerMenuBackKB())
}

func cmdNode(m *msgCtx) {
	q := strings.TrimSpace(m.arg)
	var n *node.Node
	if id, err := strconv.ParseInt(q, 10, 64); err == nil {
		n = node.GetNodeByID(m.db, id)
	}
	if n == nil {
		var id int64
		if m.db.QueryRow(`SELECT id FROM Node WHERE name = ?`, q).Scan(&id) == nil {
			n = node.GetNodeByID(m.db, id)
		}
	}
	if n == nil {
		m.reply("⚠️ Node not found. Use /nodes.", singleBackKB("nodes"))
		return
	}
	m.reply(tgNodeDetail(n), tgNodeKeyboard(n))
}

func tgNodeDetail(n *node.Node) string {
	status := "disabled"
	if n.Status {
		status = "enabled"
	}
	return fmt.Sprintf("🖥 <b>%s</b>\nID: <code>%d</code>\nAddress: <code>%s:%d</code>\nStatus: %s\nProtocol: %s", tgEsc(n.Name), n.ID, tgEsc(n.Address), n.Port, status, n.Protocol)
}

func tgNodeKeyboard(n *node.Node) any {
	return map[string]any{"inline_keyboard": [][]map[string]any{
		{{"text": "⬅️ Nodes", "callback_data": "nodes"}},
	}}
}

func cmdBackup(m *msgCtx) {
	m.reply("💾 <b>Backup</b>\n\nCreate a verified panel database snapshot now?", map[string]any{"inline_keyboard": [][]map[string]any{
		{{"text": "Create backup", "callback_data": "backup:run"}, {"text": "Cancel", "callback_data": "dash"}},
	}})
}

func tgRunBackup(m *msgCtx) {
	if TgAdminBackup == nil {
		m.reply("❌ Backup hook is unavailable.", ownerMenuBackKB())
		return
	}
	path, err := TgAdminBackup()
	if err != nil || path == "" {
		m.reply("❌ Backup failed.", ownerMenuBackKB())
		return
	}
	audit.Record(m.db, "telegram-bot", "Backup.Create", "info", "Backup created via Telegram.", map[string]any{"path": path})
	m.reply("✅ Backup created:\n<code>"+tgEsc(path)+"</code>", ownerMenuBackKB())
}

func tgSetUserActive(db *sql.DB, u *tgUser, active bool) error {
	val := 0
	if active {
		val = 1
	}
	if _, err := db.Exec(`UPDATE User SET is_active = ? WHERE id = ?`, val, u.ID); err != nil {
		return err
	}
	u.IsActive = int64(val)
	audit.Record(db, "telegram-bot", "User.Status", "info", "User enabled or disabled via Telegram.", map[string]any{"target": u.Name, "active": active})
	node.SyncUserPolicy(db, u.ID, time.Now())
	return nil
}

func tgResetUsage(db *sql.DB, u *tgUser) error {
	var used int64
	var state sql.NullString
	if err := db.QueryRow(`SELECT COALESCE(used,0), COALESCE(node_usage,'{}') FROM User WHERE id = ?`, u.ID).Scan(&used, &state); err != nil {
		return err
	}
	data := map[string]any{}
	if err := json.Unmarshal([]byte(state.String), &data); err != nil {
		log.Printf("telegram: parse node usage: %v", err)
	}
	data[node.ReseedMarkerKey] = true
	merged, _ := json.Marshal(data)
	if _, err := db.Exec(`UPDATE User SET used = 0, last_node_usage = 0, node_usage = ? WHERE id = ?`, string(merged), u.ID); err != nil {
		return err
	}
	audit.Record(db, "telegram-bot", "User.ResetUsage", "info", "Usage reset via Telegram.", map[string]any{"target": u.Name})
	node.SyncUserPolicy(db, u.ID, time.Now())
	return nil
}

func tgKickUser(db *sql.DB, u *tgUser) (int, []string) {
	nodes := node.GetActiveNodes(db)
	if len(nodes) == 0 {
		return 0, nil
	}
	pid := node.PanelIDFor(db)
	uid := strconv.FormatInt(u.ID, 10)
	share := node.FairShareTimeout(node.RequestFanoutDeadline, len(nodes), node.NodeFanoutLimit)
	calls := make([]func() any, 0, len(nodes))
	for _, n := range nodes {
		n := n
		calls = append(calls, func() any {
			res, err := node.NodeClient(n, pid).DisconnectUser(uid, false, share)
			if err != nil || res == nil {
				return nil
			}
			return res
		})
	}
	killed := 0
	var failed []string
	for i, item := range node.GatherNodes(calls, node.RequestFanoutDeadline) {
		res, ok := item.(*node.DisconnectResponse)
		if !ok || res == nil {
			if i < len(nodes) {
				failed = append(failed, nodes[i].Name)
			}
			continue
		}
		killed += res.KilledSessions + len(res.RemovedMarkers)
	}
	return killed, failed
}

func cmdHelp(m *msgCtx) {
	db, chatID := m.db, m.chatID
	if tgIsAdmin(db, chatID) {
		m.reply("ℹ️ <b>Administrator commands</b>\n\n📊 /dashboard — panel summary\n📋 /users [search] — user list\n👤 /user &lt;name|uuid&gt; — details & actions\n➕ /new &lt;name&gt; [days] [gb]\n🔑 /invite &lt;user&gt;\n🔄 /rotate &lt;user&gt; — revoke subscription link\n🖥 /nodes, /node — read-only status\n💾 /backup, /backups (restore in panel)\n⚙️ /settings, /set\n📈 /top\n📜 /audit\n✏️ /extend &lt;user&gt; &lt;days&gt; [gb]\n\nTap a user for management buttons.", ownerMenuBackKB())
		return
	}
	if u, err := userByChat(db, chatID); err == nil && u != nil {
		m.reply("ℹ️ <b>Available commands:</b>\n\n📊 <b>/me</b> — traffic & expiry\n📥 <b>/ovpn</b> — download config\n🔗 <b>/subscription</b> — copy link\n🖥 <b>/nodes</b> — node status\n💾 <b>/balance</b> — quota details", userMenuBackKB())
		return
	}
	m.reply("👋 You need an activation link first.\n\nAsk your operator — then send <code>/start &lt;token&gt;</code>.", retryKB())
}

func tgHandleAdminCallback(db *sql.DB, token string, ownerID, chatID, fromID int64, callbackID, data string, messageID int) bool {
	// Inline results can be posted in any chat. Authorize by the Telegram user
	// who tapped, not by the chat, then send admin output privately.
	adminUser := tgIsAdmin(db, fromID) || (fromID == 0 && tgIsAdmin(db, chatID))
	// Admin-only namespaces. A non-admin gets no mutation path.
	adminAction := strings.HasPrefix(data, "u:") || strings.HasPrefix(data, "n:") || strings.HasPrefix(data, "users:") || strings.HasPrefix(data, "ext:") ||
		data == "dash" || data == "backup" || data == "backup:run" || data == "newhelp" || data == "settings" || data == "top" || data == "backups" || data == "audit"
	if adminAction && !adminUser {
		tgAnswerCallback(token, callbackID, "Admin only")
		return true
	}
	if adminAction {
		tgAnswerCallback(token, callbackID, "")
		if fromID != 0 && chatID != fromID {
			chatID = fromID
			messageID = 0 // the original message is in another chat
		}
	}
	m := &msgCtx{db: db, token: token, ownerID: ownerID, chatID: chatID, messageID: messageID}
	switch {
	case data == "dash":
		cmdDashboard(m)
	case data == "newhelp":
		cmdNewUser(m)
	case strings.HasPrefix(data, "users:"):
		m.arg = strings.TrimPrefix(data, "users:")
		cmdUsers(m)
	case data == "backup":
		cmdBackup(m)
	case data == "backup:run":
		tgRunBackup(m)
	case data == "settings":
		cmdSettings(m)
	case data == "top":
		cmdTop(m)
	case data == "backups":
		cmdBackups(m)
	case data == "audit":
		cmdAudit(m)
	case strings.HasPrefix(data, "ext:days:"):
		parts := strings.Split(data, ":")
		if len(parts) != 4 {
			return true
		}
		u, err := tgFindUser(db, parts[2])
		if err != nil {
			m.reply("⚠️ User not found.", ownerMenuBackKB())
			return true
		}
		if !tgMarkExtDays(chatID, data) {
			m.reply("ℹ️ Already applied.", ownerMenuBackKB())
			return true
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
			m.reply("❌ Could not extend this user.", ownerMenuBackKB())
			return true
		}
		audit.Record(db, "telegram-bot", "User.Extend", "info", "Extended via Telegram.", map[string]any{"target": u.Name, "days": days})
		m.reply("✅ Extended <b>"+tgEsc(u.Name)+"</b>\n\nExpires "+expiryStr, ownerMenuBackKB())
	case strings.HasPrefix(data, "ext:"):
		uuid := strings.TrimPrefix(data, "ext:")
		u, err := tgFindUser(db, uuid)
		if err != nil {
			m.reply("⚠️ User not found.", ownerMenuBackKB())
			return true
		}
		kbd := map[string]any{"inline_keyboard": [][]map[string]any{
			{{"text": "+7 days", "callback_data": "ext:days:" + uuid + ":7"}, {"text": "+30 days", "callback_data": "ext:days:" + uuid + ":30"}},
			{{"text": "+90 days", "callback_data": "ext:days:" + uuid + ":90"}, {"text": "Cancel", "callback_data": "list"}},
		}}
		m.reply("✏️ <b>Extend "+tgEsc(u.Name)+"</b>\n\nChoose duration:", kbd)
	case strings.HasPrefix(data, "u:"):
		parts := strings.Split(data, ":")
		if len(parts) == 2 {
			// Plain user-row tap (and delete-confirm Cancel): open the detail view.
			u, err := tgFindUser(db, parts[1])
			if err != nil {
				m.reply("⚠️ User not found.", ownerMenuBackKB())
				return true
			}
			m.reply(tgUserDetail(u), tgUserKeyboard(u))
			return true
		}
		if len(parts) < 3 {
			return true
		}
		action, uuid := parts[1], parts[2]
		u, err := tgFindUser(db, uuid)
		if err != nil {
			m.reply("⚠️ User not found.", ownerMenuBackKB())
			return true
		}
		switch action {
		case "toggle":
			if err := tgSetUserActive(db, u, u.IsActive == 0); err != nil {
				m.reply("❌ Could not change status.", ownerMenuBackKB())
			} else {
				u, _ = tgFindUser(db, uuid)
				m.reply(tgUserDetail(u), tgUserKeyboard(u))
			}
		case "reset":
			if err := tgResetUsage(db, u); err != nil {
				m.reply("❌ Could not reset usage.", ownerMenuBackKB())
			} else {
				m.reply("♻️ Usage reset for <b>"+tgEsc(u.Name)+"</b>.", tgUserKeyboard(u))
			}
		case "kick":
			killed, failed := tgKickUser(db, u)
			msg := fmt.Sprintf("🔌 Kicked %d session(s) for <b>%s</b>.", killed, tgEsc(u.Name))
			if len(failed) > 0 {
				msg += "\n⚠️ Unreachable: " + tgEsc(strings.Join(failed, ", "))
			}
			audit.Record(db, "telegram-bot", "User.Kick", "info", "Sessions kicked via Telegram.", map[string]any{"target": u.Name, "killed": killed})
			m.reply(msg, tgUserKeyboard(u))
		case "invite":
			raw, err := tgIssueActivation(db, u)
			if err != nil {
				m.reply("❌ Could not issue an invite.", ownerMenuBackKB())
			} else {
				m.reply("🔑 Invite for <b>"+tgEsc(u.Name)+"</b>:\n\n"+tgActivationLink(m.token, raw), ownerMenuBackKB())
			}
		case "rot":
			tok := tgNewSubToken()
			if tok == "" {
				m.reply("❌ Could not rotate.", ownerMenuBackKB())
			} else if _, err := db.Exec(`UPDATE User SET sub_token = ? WHERE id = ?`, tok, u.ID); err != nil {
				m.reply("❌ Could not rotate.", ownerMenuBackKB())
			} else {
				audit.Record(db, "telegram-bot", "User.RotateSubscription", "info", "Subscription token rotated via Telegram.", map[string]any{"target": u.Name})
				m.reply("🔄 New subscription link:\n"+subURL(db, tok), ownerMenuBackKB())
			}
		case "del":
			m.reply("🗑 Delete <b>"+tgEsc(u.Name)+"</b>? Undo is available for 10 seconds.", map[string]any{"inline_keyboard": [][]map[string]any{
				{{"text": "Delete", "callback_data": "u:delok:" + u.UUID}, {"text": "Cancel", "callback_data": "u:" + u.UUID}},
			}})
		case "delok":
			if TgAdminDeleteUser == nil {
				m.reply("❌ Delete hook is unavailable.", ownerMenuBackKB())
				return true
			}
			tgQueueDelete(chatID, token, "user", u.ID, u.UUID, u.Name, func() error {
				if err := TgAdminDeleteUser(db, u.ID); err != nil {
					return err
				}
				audit.Record(db, "telegram-bot", "User.Delete", "warning", "User deleted via Telegram.", map[string]any{"target": u.Name})
				return nil
			})
			m.reply("🗑 Delete queued for <b>"+tgEsc(u.Name)+"</b>. Undo within 10 seconds.", map[string]any{"inline_keyboard": [][]map[string]any{{{"text": "Undo", "callback_data": "u:undel:" + u.UUID}}}})
		case "undel":
			if tgCancelDelete(chatID) {
				m.reply("↩️ Delete cancelled.", ownerMenuBackKB())
			} else {
				m.reply("ℹ️ Nothing to undo.", ownerMenuBackKB())
			}
		default:
			m.reply(tgUserDetail(u), tgUserKeyboard(u))
		}
	case strings.HasPrefix(data, "n:"):
		parts := strings.Split(data, ":")
		if len(parts) < 3 {
			return true
		}
		id, err := strconv.ParseInt(parts[2], 10, 64)
		if err != nil {
			return true
		}
		n := node.GetNodeByID(db, id)
		if n == nil {
			m.reply("⚠️ Node not found.", ownerMenuBackKB())
			return true
		}
		m.reply(tgNodeDetail(n), tgNodeKeyboard(n))
	default:
		return false
	}
	return true
}

type inlineActivation struct {
	token string
}

var tgInlineActivations sync.Map // userID -> inlineActivation

func tgInlineActivationLink(db *sql.DB, botToken string, u *tgUser) string {
	if v, ok := tgInlineActivations.Load(u.ID); ok {
		return tgActivationLink(botToken, v.(inlineActivation).token)
	}
	token, err := tgIssueActivation(db, u)
	if err != nil {
		return ""
	}
	tgInlineActivations.Store(u.ID, inlineActivation{token: token})
	return tgActivationLink(botToken, token)
}

func TgHandleInlineQuery(db *sql.DB, token string, ownerID int64, q *tgInlineQuery) {
	if q == nil || q.ID == "" || q.From == nil {
		return
	}
	var results []map[string]any
	if tgIsAdmin(db, q.From.ID) {
		query := strings.TrimSpace(q.Query)
		if query != "" {
			rows, err := db.Query(`SELECT id, uuid, COALESCE(sub_token,''), name, total, used, expiry_date, is_active, max_logins, telegram_chat_id
				FROM User WHERE LOWER(name) LIKE LOWER(?) OR LOWER(uuid) LIKE LOWER(?) ORDER BY name LIMIT 10`, "%"+query+"%", "%"+query+"%")
			if err == nil {
				defer rows.Close()
				for rows.Next() {
					var u tgUser
					if rows.Scan(&u.ID, &u.UUID, &u.SubToken, &u.Name, &u.Total, &u.Used, &u.Expiry, &u.IsActive, &u.MaxLogins, &u.ChatID) != nil {
						continue
					}
					results = append(results, tgInlineResults(db, token, &u)...)
				}
			}
		}
	} else if u, err := userByChat(db, q.From.ID); err == nil && u != nil {
		// A linked user gets their own customer-safe subscription link.
		if link := subURL(db, u.SubToken); link != "" {
			results = append(results, map[string]any{
				"type":        "article",
				"id":          u.UUID + ":self",
				"title":       "My subscription — " + u.Name,
				"description": "Send my OpenVPN config link",
				"input_message_content": map[string]any{
					"message_text": "📥 <b>OpenVPN config</b>\n\n" + tgEsc(link),
					"parse_mode":   "HTML",
				},
				"reply_markup": map[string]any{"inline_keyboard": [][]map[string]any{{{"text": "Open download page", "url": link}}}},
			})
		}
	}
	tgPost(token, "answerInlineQuery", map[string]any{"inline_query_id": q.ID, "cache_time": 0, "results": results})
}

func tgManageDeepLink(botToken string, u *tgUser) string {
	username := tgBotUsername(botToken)
	if username == "" {
		return ""
	}
	return "https://t.me/" + username + "?start=manage_" + u.UUID
}

// tgInlineResults are the safe things an admin can post in any chat. The
// result ids carry the user internally; the visible text never exposes UUIDs
// or admin-only actions.
func tgInlineResults(db *sql.DB, botToken string, u *tgUser) []map[string]any {
	name := u.Name
	if name == "" {
		name = "user"
	}
	status := "🟢 active"
	if u.IsActive == 0 {
		status = "🔴 disabled"
	}
	expiry := ""
	if u.Expiry.Valid && u.Expiry.String != "" {
		expiry = " · expires " + formatDate(u.Expiry.String)
	}
	detail := "👤 <b>" + tgEsc(name) + "</b>\n" + status + expiry
	manageURL := tgManageDeepLink(botToken, u)
	manageRow := []map[string]any{}
	if manageURL != "" {
		manageRow = append(manageRow, map[string]any{"text": "Manage in bot", "url": manageURL})
	}
	var out []map[string]any
	detailResult := map[string]any{
		"type":        "article",
		"id":          u.UUID + ":detail",
		"title":       "User detail — " + name,
		"description": status + expiry,
		"input_message_content": map[string]any{
			"message_text": detail,
			"parse_mode":   "HTML",
		},
	}
	if manageURL != "" {
		detailResult["reply_markup"] = map[string]any{"inline_keyboard": [][]map[string]any{manageRow}}
	}
	out = append(out, detailResult)
	if link := subURL(db, u.SubToken); link != "" {
		out = append(out, map[string]any{
			"type":        "article",
			"id":          u.UUID + ":config",
			"title":       "OVPN config — " + name,
			"description": "Send the subscription/download link",
			"input_message_content": map[string]any{
				"message_text": "📥 <b>OpenVPN config for " + tgEsc(name) + "</b>\n\n" + tgEsc(link),
				"parse_mode":   "HTML",
			},
			"reply_markup": inlineRows([][]map[string]any{append([]map[string]any{{"text": "Open download page", "url": link}}, manageRow...)}),
		})
	}
	if link := tgInlineActivationLink(db, botToken, u); link != "" {
		out = append(out, map[string]any{
			"type":        "article",
			"id":          u.UUID + ":activation",
			"title":       "Activation link — " + name,
			"description": "One-time Telegram binding link",
			"input_message_content": map[string]any{
				"message_text": "🔑 <b>Activation for " + tgEsc(name) + "</b>\n\n" + tgEsc(link),
				"parse_mode":   "HTML",
			},
			"reply_markup": inlineRows([][]map[string]any{append([]map[string]any{{"text": "Open bot", "url": link}}, manageRow...)}),
		})
	}
	return out
}

func inlineRows(rows [][]map[string]any) map[string]any {
	out := make([][]map[string]any, 0, len(rows))
	for _, row := range rows {
		if len(row) > 0 {
			out = append(out, row)
		}
	}
	return map[string]any{"inline_keyboard": out}
}

func cmdSettings(m *msgCtx) {
	m.reply(settingsText(m.db), ownerMenuBackKB())
}

func settingsText(db *sql.DB) string {
	var prefix, subPath, backupTime, urlpath string
	var autoBackup, telegramBackup int
	err := db.QueryRow(`SELECT COALESCE(subscription_url_prefix,''), COALESCE(subscription_path,'sub'),
		COALESCE(auto_backup_enabled,0), COALESCE(auto_backup_time,'03:30'),
		COALESCE(telegram_backup_enabled,0), COALESCE(urlpath,'') FROM Setting LIMIT 1`).
		Scan(&prefix, &subPath, &autoBackup, &backupTime, &telegramBackup, &urlpath)
	if err != nil {
		return "❌ Could not read settings."
	}
	if prefix == "" {
		prefix = strings.TrimSpace(os.Getenv("PublicUrl"))
	}
	if prefix == "" {
		prefix = "—"
	}
	return fmt.Sprintf("⚙️ <b>Settings</b>\n\nSub URL: <code>%s</code>\nSub path: <code>%s</code>\nPanel path: <code>/%s</code>\nAuto backup: %s at %s\nTelegram backup: %s", tgEsc(prefix), tgEsc(subPath), tgEsc(strings.Trim(urlpath, "/")), map[int]string{0: "off", 1: "on"}[autoBackup], backupTime, map[int]string{0: "off", 1: "on"}[telegramBackup])
}

func cmdTop(m *msgCtx) {
	db := m.db
	rows, err := db.Query(`SELECT name, COALESCE(used,0) FROM User ORDER BY COALESCE(used,0) DESC LIMIT 5`)
	if err != nil {
		m.reply("❌ Could not read usage.", ownerMenuBackKB())
		return
	}
	defer rows.Close()
	var lines []string
	for rows.Next() {
		var name string
		var used int64
		if rows.Scan(&name, &used) == nil {
			lines = append(lines, "• "+tgEsc(name)+" — "+formatBytes(used))
		}
	}
	if len(lines) == 0 {
		m.reply("ℹ️ No usage yet.", ownerMenuBackKB())
		return
	}
	m.reply("📈 <b>Top users by traffic</b>\n\n"+strings.Join(lines, "\n"), ownerMenuBackKB())
}

// tgAdminIDs returns every Telegram account belonging to the single
// administrator: the primary chat ID in Setting (which also receives all
// alerts) plus any additional account IDs in TelegramAdmin. All accounts
// have identical access; there are no tiers or other administrators.
func tgAdminIDs(db *sql.DB) map[int64]bool {
	out := map[int64]bool{}
	var owner sql.NullInt64
	_ = db.QueryRow(`SELECT owner_telegram_id FROM Setting LIMIT 1`).Scan(&owner)
	if owner.Valid && owner.Int64 != 0 {
		out[owner.Int64] = true
	}
	rows, err := db.Query(`SELECT chat_id FROM TelegramAdmin`)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var id int64
			if rows.Scan(&id) == nil && id != 0 {
				out[id] = true
			}
		}
	}
	return out
}

func tgIsAdmin(db *sql.DB, id int64) bool {
	if id == 0 {
		return false
	}
	return tgAdminIDs(db)[id]
}
