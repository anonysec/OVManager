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
	TgAdminDeleteUser    func(db *sql.DB, userID int64) error
	TgAdminBackup        func() (string, error)
	TgAdminListBackups   func() ([]TgBackupInfo, error)
	TgAdminRestoreBackup func(name string) error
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

func tgEsc(s string) string { return html.EscapeString(s) }

func tgFindUser(db *sql.DB, q string) (*tgUser, error) {
	q = strings.TrimSpace(q)
	if q == "" {
		return nil, sql.ErrNoRows
	}
	u := &tgUser{}
	err := db.QueryRow(`SELECT id, uuid, COALESCE(sub_token,''), name, total, used, expiry_date, is_active, max_logins, telegram_chat_id
		FROM User WHERE uuid = ? OR name = ? ORDER BY id LIMIT 1`, q, q).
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
		expiry = u.Expiry.String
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
	db, token, chatID := m.db, m.token, m.chatID
	var users, active, expired int
	var used int64
	_ = db.QueryRow(`SELECT COUNT(*), COALESCE(SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN expiry_date IS NOT NULL AND expiry_date <> '' AND expiry_date < date('now') THEN 1 ELSE 0 END),0),
		COALESCE(SUM(used),0) FROM User`).Scan(&users, &active, &expired, &used)
	var nodes, online int
	_ = db.QueryRow(`SELECT COUNT(*), COALESCE(SUM(CASE WHEN status = 1 THEN 1 ELSE 0 END),0) FROM Node`).Scan(&nodes, &online)
	var lastBackup sql.NullString
	_ = db.QueryRow(`SELECT backup_last_success_day FROM Setting LIMIT 1`).Scan(&lastBackup)
	backup := "—"
	if lastBackup.Valid && lastBackup.String != "" {
		backup = lastBackup.String
	}
	text := fmt.Sprintf("📊 <b>Dashboard</b>\n\n👥 Users: %d (%d active, %d expired)\n📦 Traffic counted: %s\n🖥 Nodes: %d (%d enabled)\n💾 Last backup: %s",
		users, active, expired, formatBytes(used), nodes, online, backup)
	tgSendKB(token, chatID, text, ownerMenuKB())
}

func cmdUsers(m *msgCtx) {
	db, token, chatID := m.db, m.token, m.chatID
	offset := 0
	query := strings.TrimSpace(m.arg)
	if query != "" && !strings.ContainsAny(query, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ@_-.") {
		if n, err := strconv.Atoi(query); err == nil && n >= 0 {
			offset = n
			query = ""
		}
	}
	rows, err := db.Query(`SELECT uuid, name, is_active, expiry_date, used, total FROM User
		WHERE (? = '' OR name LIKE ? OR uuid LIKE ?) ORDER BY id LIMIT 10 OFFSET ?`,
		query, "%"+query+"%", "%"+query+"%", offset)
	if err != nil {
		tgSendKB(token, chatID, "❌ Could not list users.", ownerMenuKB())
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
		var total sql.NullInt64
		if rows.Scan(&uuid, &name, &active, &expiry, &used, &total) != nil {
			continue
		}
		count++
		state := "🟢"
		if active == 0 {
			state = "🔴"
		}
		exp := "—"
		if expiry.Valid && expiry.String != "" {
			exp = expiry.String[:min(10, len(expiry.String))]
		}
		quota := "∞"
		if total.Valid && total.Int64 > 0 {
			quota = formatBytes(total.Int64)
		}
		lines = append(lines, fmt.Sprintf("%s %s · %s · %s/%s", state, tgEsc(name.String), exp, formatBytes(used), quota))
		if uuid.Valid {
			kbd = append(kbd, []map[string]any{{"text": state + " " + name.String, "callback_data": "u:" + uuid.String}})
		}
	}
	if len(lines) == 0 {
		tgSendKB(token, chatID, "ℹ️ No users found.", ownerMenuKB())
		return
	}
	if len(lines) == 10 {
		kbd = append(kbd, []map[string]any{{"text": "➡️ Next page", "callback_data": "users:" + strconv.Itoa(offset+10)}})
	}
	if offset > 0 {
		kbd = append(kbd, []map[string]any{{"text": "⬅️ Previous", "callback_data": "users:" + strconv.Itoa(max(0, offset-10))}})
	}
	tgSendKB(token, chatID, "📋 <b>Users</b>\n\n"+strings.Join(lines, "\n"), map[string]any{"inline_keyboard": kbd})
}

func cmdUser(m *msgCtx) {
	u, err := tgFindUser(m.db, m.arg)
	if err != nil {
		tgSendKB(m.token, m.chatID, "⚠️ User not found. Use /users.", ownerMenuKB())
		return
	}
	tgSendKB(m.token, m.chatID, tgUserDetail(u), tgUserKeyboard(u))
}

func tgNewSubToken() string {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return ""
	}
	return hex.EncodeToString(raw)
}

func cmdNewUser(m *msgCtx) {
	db, token, chatID := m.db, m.token, m.chatID
	fields := strings.Fields(m.arg)
	if len(fields) == 0 {
		tgSendKB(token, chatID, "➕ <b>New user</b>\n\nUsage: <code>/new &lt;name&gt; [days] [gb]</code>\nExample: <code>/new alice 30 100</code>", ownerMenuKB())
		return
	}
	name := strings.ReplaceAll(fields[0], " ", "_")
	if len([]rune(name)) < 3 || len([]rune(name)) > 64 {
		tgSendKB(token, chatID, "⚠️ Name must be 3..64 characters.", ownerMenuKB())
		return
	}
	days := 30
	if len(fields) > 1 {
		if n, err := strconv.Atoi(fields[1]); err == nil && n > 0 && n <= 3650 {
			days = n
		} else {
			tgSendKB(token, chatID, "⚠️ Days must be 1..3650.", ownerMenuKB())
			return
		}
	}
	gb := 100.0
	if len(fields) > 2 {
		if n, err := strconv.ParseFloat(fields[2], 64); err == nil && n >= 0 && n <= 10240 {
			gb = n
		} else {
			tgSendKB(token, chatID, "⚠️ GB must be 0..10240.", ownerMenuKB())
			return
		}
	}
	var exists int
	_ = db.QueryRow(`SELECT COUNT(*) FROM User WHERE name = ?`, name).Scan(&exists)
	if exists > 0 {
		tgSendKB(token, chatID, "⚠️ User name already exists.", ownerMenuKB())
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
		tgSendKB(token, chatID, "❌ Could not create user.", ownerMenuKB())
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
		if raw, err := tgIssueActivation(db, u, 7); err == nil {
			msg += "\n\n🔑 Invite: " + tgActivationLink(m.token, raw)
		}
	}
	tgSendKB(token, chatID, msg, ownerMenuKB())
}

func tgIssueActivation(db *sql.DB, u *tgUser, days int) (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	tokenHex := hex.EncodeToString(raw)
	hash := sha256.Sum256(raw)
	expires := float64(time.Now().UnixNano())/1e9 + float64(days*24*60*60)
	if _, err := db.Exec(`UPDATE User SET activation_token_hash = ?, activation_token_expires_at = ? WHERE id = ?`,
		hex.EncodeToString(hash[:]), expires, u.ID); err != nil {
		return "", err
	}
	audit.Record(db, "telegram-bot", "User.ActivationIssue", "info", "Activation token issued via Telegram.",
		map[string]any{"target": u.Name, "days": days})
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
		tgSendKB(m.token, m.chatID, "⚠️ Usage: <code>/invite &lt;user&gt; [days]</code>", ownerMenuKB())
		return
	}
	u, err := tgFindUser(m.db, fields[0])
	if err != nil {
		tgSendKB(m.token, m.chatID, "⚠️ Usage: <code>/invite &lt;user&gt; [days]</code>", ownerMenuKB())
		return
	}
	days := 7
	if len(fields) > 1 {
		if n, err := strconv.Atoi(fields[1]); err == nil && n >= 1 && n <= 30 {
			days = n
		}
	}
	raw, err := tgIssueActivation(m.db, u, days)
	if err != nil {
		tgSendKB(m.token, m.chatID, "❌ Could not issue an invite.", ownerMenuKB())
		return
	}
	tgSendKB(m.token, m.chatID, "🔑 <b>Invite for "+tgEsc(u.Name)+"</b> (valid "+strconv.Itoa(days)+" days)\n\n"+tgActivationLink(m.token, raw)+"\n\nShow it once; it will not be displayed again.", ownerMenuKB())
}

func cmdRotate(m *msgCtx) {
	u, err := tgFindUser(m.db, m.arg)
	if err != nil {
		tgSendKB(m.token, m.chatID, "⚠️ Usage: <code>/rotate &lt;user&gt;</code>", ownerMenuKB())
		return
	}
	tokenHex := tgNewSubToken()
	if tokenHex == "" {
		tgSendKB(m.token, m.chatID, "❌ Could not rotate the token.", ownerMenuKB())
		return
	}
	if _, err := m.db.Exec(`UPDATE User SET sub_token = ? WHERE id = ?`, tokenHex, u.ID); err != nil {
		tgSendKB(m.token, m.chatID, "❌ Could not rotate the token.", ownerMenuKB())
		return
	}
	audit.Record(m.db, "telegram-bot", "User.RotateSubscription", "info", "Subscription token rotated via Telegram.", map[string]any{"target": u.Name})
	link := subURL(m.db, tokenHex)
	tgSendKB(m.token, m.chatID, "🔄 Rotated subscription token for <b>"+tgEsc(u.Name)+"</b>.\n\n"+link, ownerMenuKB())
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
		tgSendKB(m.token, m.chatID, "⚠️ Node not found. Use /nodes.", ownerMenuKB())
		return
	}
	tgSendKB(m.token, m.chatID, tgNodeDetail(n), tgNodeKeyboard(n))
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
		{{"text": "♻️ Restart VPN", "callback_data": "n:restart:" + strconv.FormatInt(n.ID, 10)}, {"text": "🔐 Renew cert", "callback_data": "n:renew:" + strconv.FormatInt(n.ID, 10)}},
		{{"text": "⬆️ Update node", "callback_data": "n:update:" + strconv.FormatInt(n.ID, 10)}, {"text": "⬅️ Nodes", "callback_data": "nodes"}},
	}}
}

func cmdBackup(m *msgCtx) {
	tgSendKB(m.token, m.chatID, "💾 <b>Backup</b>\n\nCreate a verified panel database snapshot now?", map[string]any{"inline_keyboard": [][]map[string]any{
		{{"text": "Create backup", "callback_data": "backup:run"}, {"text": "Cancel", "callback_data": "dash"}},
	}})
}

func tgRunBackup(m *msgCtx) {
	if TgAdminBackup == nil {
		tgSendKB(m.token, m.chatID, "❌ Backup hook is unavailable.", ownerMenuKB())
		return
	}
	path, err := TgAdminBackup()
	if err != nil || path == "" {
		tgSendKB(m.token, m.chatID, "❌ Backup failed.", ownerMenuKB())
		return
	}
	audit.Record(m.db, "telegram-bot", "Backup.Create", "info", "Backup created via Telegram.", map[string]any{"path": path})
	tgSendKB(m.token, m.chatID, "✅ Backup created:\n<code>"+tgEsc(path)+"</code>", ownerMenuKB())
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
	_ = json.Unmarshal([]byte(state.String), &data)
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

func tgNodeAction(db *sql.DB, id int64, action string) error {
	n := node.GetNodeByID(db, id)
	if n == nil {
		return fmt.Errorf("node not found")
	}
	c := node.NodeClient(n, node.PanelIDFor(db))
	if c == nil {
		return fmt.Errorf("node client unavailable")
	}
	switch action {
	case "restart":
		return c.RestartVPN()
	case "renew":
		return c.RenewServerCert()
	case "update":
		return c.TriggerUpdate()
	}
	return fmt.Errorf("unknown action")
}

func cmdHelp(m *msgCtx) {
	db, token, chatID, ownerID := m.db, m.token, m.chatID, m.ownerID
	if chatID == ownerID {
		tgSendKB(token, chatID, "ℹ️ <b>Owner commands</b>\n\n📊 /dashboard — panel summary\n📋 /users [search] — user list\n👤 /user &lt;name|uuid&gt; — details & actions\n➕ /new &lt;name&gt; [days] [gb]\n🔑 /invite &lt;user&gt; [days]\n🔄 /rotate &lt;user&gt; — revoke subscription link\n🖥 /nodes, /node &lt;name|id&gt;\n💾 /backup, /backups\n⚙️ /settings, /set\n📈 /top\n📜 /audit, /logs\n🖥 /nodeadd, /nodeedit, /nodedel\n✏️ /extend &lt;user&gt; &lt;days&gt; [gb]\n\nTap a user or node for inline buttons.", ownerMenuKB())
		return
	}
	if u, err := userByChat(db, chatID); err == nil && u != nil {
		tgSendKB(token, chatID, "ℹ️ <b>Available commands:</b>\n\n📊 <b>/me</b> — traffic & expiry\n📥 <b>/ovpn</b> — download config\n🔗 <b>/subscription</b> — copy link\n🖥 <b>/nodes</b> — node status\n💾 <b>/balance</b> — quota details", userMenuKB())
		return
	}
	tgSendKB(token, chatID, "👋 You need an activation link first.\n\nAsk your operator — then send <code>/start &lt;token&gt;</code>.", retryKB())
}

func tgHandleAdminCallback(db *sql.DB, token string, ownerID, chatID, fromID int64, callbackID, data string) bool {
	// Inline results can be posted in any chat. Authorize by the Telegram user
	// who tapped, not by the chat, then send admin output privately.
	isOwner := tgIsAdmin(db, fromID) || (fromID == 0 && tgIsAdmin(db, chatID))
	// Admin-only namespaces. A non-owner gets no mutation path.
	isAdmin := strings.HasPrefix(data, "u:") || strings.HasPrefix(data, "n:") || strings.HasPrefix(data, "users:") ||
		data == "dash" || data == "backup" || data == "backup:run" || data == "newhelp" || data == "settings" || data == "top" || data == "backups" || data == "audit" || strings.HasPrefix(data, "b:") || strings.HasPrefix(data, "node:")
	if isAdmin && !isOwner {
		tgAnswerCallback(token, callbackID, "Owner only")
		return true
	}
	if isAdmin {
		tgAnswerCallback(token, callbackID, "")
		if fromID != 0 && chatID != fromID {
			chatID = fromID
		}
	}
	if strings.HasPrefix(data, "node:") {
		if tgManageNodeCallback(db, token, chatID, callbackID, data) {
			return true
		}
	}
	m := &msgCtx{db: db, token: token, ownerID: ownerID, chatID: chatID}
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
	case strings.HasPrefix(data, "b:restoreok:"):
		name := strings.TrimPrefix(data, "b:restoreok:")
		if TgAdminRestoreBackup == nil {
			tgSendKB(token, chatID, "❌ Restore is unavailable.", ownerMenuKB())
			return true
		}
		if err := TgAdminRestoreBackup(name); err != nil {
			tgSendKB(token, chatID, "❌ Restore failed: "+tgEsc(err.Error()), ownerMenuKB())
			return true
		}
		audit.Record(db, "telegram-bot", "Backup.Restore", "warning", "Backup restored via Telegram.", map[string]any{"name": name})
		tgSendKB(token, chatID, "✅ Restored from <code>"+tgEsc(name)+"</code>.", ownerMenuKB())
	case strings.HasPrefix(data, "b:restore:"):
		name := strings.TrimPrefix(data, "b:restore:")
		if len(name) == 0 || strings.ContainsAny(name, "/\\") {
			tgSendKB(token, chatID, "⚠️ Invalid backup name.", ownerMenuKB())
			return true
		}
		tgSendKB(token, chatID, "♻️ Restore <code>"+tgEsc(name)+"</code>? A safety backup is created first.", map[string]any{"inline_keyboard": [][]map[string]any{
			{{"text": "Restore", "callback_data": "b:restoreok:" + name}, {"text": "Cancel", "callback_data": "backups"}},
		}})
	case strings.HasPrefix(data, "u:"):
		parts := strings.Split(data, ":")
		if len(parts) < 3 {
			return true
		}
		action, uuid := parts[1], parts[2]
		u, err := tgFindUser(db, uuid)
		if err != nil {
			tgSendKB(token, chatID, "⚠️ User not found.", ownerMenuKB())
			return true
		}
		switch action {
		case "toggle":
			if err := tgSetUserActive(db, u, u.IsActive == 0); err != nil {
				tgSendKB(token, chatID, "❌ Could not change status.", ownerMenuKB())
			} else {
				u, _ = tgFindUser(db, uuid)
				tgSendKB(token, chatID, tgUserDetail(u), tgUserKeyboard(u))
			}
		case "reset":
			if err := tgResetUsage(db, u); err != nil {
				tgSendKB(token, chatID, "❌ Could not reset usage.", ownerMenuKB())
			} else {
				tgSendKB(token, chatID, "♻️ Usage reset for <b>"+tgEsc(u.Name)+"</b>.", tgUserKeyboard(u))
			}
		case "kick":
			killed, failed := tgKickUser(db, u)
			msg := fmt.Sprintf("🔌 Kicked %d session(s) for <b>%s</b>.", killed, tgEsc(u.Name))
			if len(failed) > 0 {
				msg += "\n⚠️ Unreachable: " + tgEsc(strings.Join(failed, ", "))
			}
			audit.Record(db, "telegram-bot", "User.Kick", "info", "Sessions kicked via Telegram.", map[string]any{"target": u.Name, "killed": killed})
			tgSendKB(token, chatID, msg, tgUserKeyboard(u))
		case "invite":
			raw, err := tgIssueActivation(db, u, 7)
			if err != nil {
				tgSendKB(token, chatID, "❌ Could not issue an invite.", ownerMenuKB())
			} else {
				tgSendKB(token, chatID, "🔑 Invite for <b>"+tgEsc(u.Name)+"</b>:\n\n"+tgActivationLink(m.token, raw), ownerMenuKB())
			}
		case "rot":
			tok := tgNewSubToken()
			if tok == "" {
				tgSendKB(token, chatID, "❌ Could not rotate.", ownerMenuKB())
			} else {
				_, _ = db.Exec(`UPDATE User SET sub_token = ? WHERE id = ?`, tok, u.ID)
				audit.Record(db, "telegram-bot", "User.RotateSubscription", "info", "Subscription token rotated via Telegram.", map[string]any{"target": u.Name})
				tgSendKB(token, chatID, "🔄 New subscription link:\n"+subURL(db, tok), ownerMenuKB())
			}
		case "del":
			tgSendKB(token, chatID, "🗑 Delete <b>"+tgEsc(u.Name)+"</b>? Undo is available for 10 seconds.", map[string]any{"inline_keyboard": [][]map[string]any{
				{{"text": "Delete", "callback_data": "u:delok:" + u.UUID}, {"text": "Cancel", "callback_data": "u:" + u.UUID}},
			}})
		case "delok":
			if TgAdminDeleteUser == nil {
				tgSendKB(token, chatID, "❌ Delete hook is unavailable.", ownerMenuKB())
				return true
			}
			tgQueueDelete(chatID, token, "user", u.ID, u.UUID, u.Name, func() error {
				if err := TgAdminDeleteUser(db, u.ID); err != nil {
					return err
				}
				audit.Record(db, "telegram-bot", "User.Delete", "warning", "User deleted via Telegram.", map[string]any{"target": u.Name})
				return nil
			})
			tgSendKB(token, chatID, "🗑 Delete queued for <b>"+tgEsc(u.Name)+"</b>. Undo within 10 seconds.", map[string]any{"inline_keyboard": [][]map[string]any{{{"text": "Undo", "callback_data": "u:undel:" + u.UUID}}}})
		case "undel":
			if tgCancelDelete(chatID) {
				tgSendKB(token, chatID, "↩️ Delete cancelled.", ownerMenuKB())
			} else {
				tgSendKB(token, chatID, "ℹ️ Nothing to undo.", ownerMenuKB())
			}
		default:
			tgSendKB(token, chatID, tgUserDetail(u), tgUserKeyboard(u))
		}
	case strings.HasPrefix(data, "n:"):
		parts := strings.Split(data, ":")
		if len(parts) < 3 {
			return true
		}
		action := parts[1]
		id, err := strconv.ParseInt(parts[2], 10, 64)
		if err != nil {
			return true
		}
		n := node.GetNodeByID(db, id)
		if n == nil {
			tgSendKB(token, chatID, "⚠️ Node not found.", ownerMenuKB())
			return true
		}
		switch action {
		case "restart", "renew", "update":
			labels := map[string]string{"restart": "restart VPN", "renew": "renew the certificate", "update": "update the node"}
			tgSendKB(token, chatID, "⚠️ Confirm: "+labels[action]+" on <b>"+tgEsc(n.Name)+"</b>?", map[string]any{"inline_keyboard": [][]map[string]any{
				{{"text": "Confirm", "callback_data": "n:" + action + "ok:" + parts[2]}, {"text": "Cancel", "callback_data": "n:show:" + parts[2]}},
			}})
		case "show":
			tgSendKB(token, chatID, tgNodeDetail(n), tgNodeKeyboard(n))
		case "logs":
			m.arg = n.Name
			cmdLogs(m)
		default:
			if strings.HasSuffix(action, "ok") {
				real := strings.TrimSuffix(action, "ok")
				if err := tgNodeAction(db, id, real); err != nil {
					tgSendKB(token, chatID, "❌ "+real+" failed: "+tgEsc(err.Error()), tgNodeKeyboard(n))
				} else {
					audit.Record(db, "telegram-bot", "Node."+map[string]string{"restart": "Restart", "renew": "Renew", "update": "Update"}[real], "info", "Node action via Telegram.", map[string]any{"target": n.Name})
					tgSendKB(token, chatID, "✅ "+real+" sent to <b>"+tgEsc(n.Name)+"</b>.", tgNodeKeyboard(n))
				}
			} else {
				tgSendKB(token, chatID, tgNodeDetail(n), tgNodeKeyboard(n))
			}
		}
	default:
		return false
	}
	return true
}

type inlineActivation struct {
	token   string
	expires time.Time
}

var tgInlineActivations sync.Map // userID -> inlineActivation

func tgInlineActivationLink(db *sql.DB, botToken string, u *tgUser) string {
	if v, ok := tgInlineActivations.Load(u.ID); ok {
		ia := v.(inlineActivation)
		if time.Now().Before(ia.expires) {
			return tgActivationLink(botToken, ia.token)
		}
		tgInlineActivations.Delete(u.ID)
	}
	token, err := tgIssueActivation(db, u, 7)
	if err != nil {
		return ""
	}
	tgInlineActivations.Store(u.ID, inlineActivation{token: token, expires: time.Now().Add(time.Hour)})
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
				FROM User WHERE name LIKE ? OR uuid LIKE ? ORDER BY name LIMIT 10`, "%"+query+"%", "%"+query+"%")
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
		expiry = " · expires " + u.Expiry.String
	}
	detail := "👤 <b>" + tgEsc(name) + "</b>\n" + status + expiry
	var out []map[string]any
	out = append(out, map[string]any{
		"type":        "article",
		"id":          u.UUID + ":detail",
		"title":       "User detail — " + name,
		"description": status + expiry,
		"input_message_content": map[string]any{
			"message_text": detail,
			"parse_mode":   "HTML",
		},
	})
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
			"reply_markup": map[string]any{"inline_keyboard": [][]map[string]any{{{"text": "Open download page", "url": link}}}},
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
			"reply_markup": map[string]any{"inline_keyboard": [][]map[string]any{{{"text": "Open bot", "url": link}}}},
		})
	}
	return out
}

// TgHandleChosenInlineResult turns an admin's inline selection into a normal
// management card in that admin's private bot chat. The shared inline message
// itself stays customer-safe.
func TgHandleChosenInlineResult(db *sql.DB, token string, ownerID int64, c *tgChosenInlineResult) {
	if c == nil || c.From == nil || !tgIsAdmin(db, c.From.ID) {
		return
	}
	uuid, _, ok := strings.Cut(c.ResultID, ":")
	if !ok || uuid == "" {
		return
	}
	u, err := tgFindUser(db, uuid)
	if err != nil {
		return
	}
	tgSendKB(token, c.From.ID, "🛠 <b>Manage "+tgEsc(u.Name)+"</b>\n\n"+tgUserDetail(u), tgUserKeyboard(u))
}

func cmdSettings(m *msgCtx) {
	db, token, chatID := m.db, m.token, m.chatID
	var prefix, subPath, backupTime, urlpath string
	var autoBackup, telegramBackup int
	err := db.QueryRow(`SELECT COALESCE(subscription_url_prefix,''), COALESCE(subscription_path,'sub'),
		COALESCE(auto_backup_enabled,0), COALESCE(auto_backup_time,'03:30'),
		COALESCE(telegram_backup_enabled,0), COALESCE(urlpath,'') FROM Setting LIMIT 1`).
		Scan(&prefix, &subPath, &autoBackup, &backupTime, &telegramBackup, &urlpath)
	if err != nil {
		tgSendKB(token, chatID, "❌ Could not read settings.", ownerMenuKB())
		return
	}
	if prefix == "" {
		prefix = strings.TrimSpace(os.Getenv("PublicUrl"))
	}
	if prefix == "" {
		prefix = "—"
	}
	text := fmt.Sprintf("⚙️ <b>Settings</b>\n\nSub URL: <code>%s</code>\nSub path: <code>%s</code>\nPanel path: <code>/%s</code>\nAuto backup: %s at %s\nTelegram backup: %s", tgEsc(prefix), tgEsc(subPath), tgEsc(strings.Trim(urlpath, "/")), map[int]string{0: "off", 1: "on"}[autoBackup], backupTime, map[int]string{0: "off", 1: "on"}[telegramBackup])
	tgSendKB(token, chatID, text, ownerMenuKB())
}

func cmdTop(m *msgCtx) {
	db, token, chatID := m.db, m.token, m.chatID
	rows, err := db.Query(`SELECT name, COALESCE(used,0) FROM User ORDER BY COALESCE(used,0) DESC LIMIT 5`)
	if err != nil {
		tgSendKB(token, chatID, "❌ Could not read usage.", ownerMenuKB())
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
		tgSendKB(token, chatID, "ℹ️ No usage yet.", ownerMenuKB())
		return
	}
	tgSendKB(token, chatID, "📈 <b>Top users by traffic</b>\n\n"+strings.Join(lines, "\n"), ownerMenuKB())
}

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

func cmdAdmins(m *msgCtx) {
	if !tgIsAdmin(m.db, m.chatID) {
		return
	}
	var owner sql.NullInt64
	_ = m.db.QueryRow(`SELECT owner_telegram_id FROM Setting LIMIT 1`).Scan(&owner)
	var lines []string
	if owner.Valid {
		lines = append(lines, "• <code>"+strconv.FormatInt(owner.Int64, 10)+"</code> — owner")
	}
	rows, err := m.db.Query(`SELECT chat_id, label FROM TelegramAdmin ORDER BY added_at`)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var id int64
			var label string
			if rows.Scan(&id, &label) == nil {
				lines = append(lines, "• <code>"+strconv.FormatInt(id, 10)+"</code> — "+tgEsc(label))
			}
		}
	}
	if len(lines) == 0 {
		tgSendKB(m.token, m.chatID, "ℹ️ No admins configured.", ownerMenuKB())
		return
	}
	tgSendKB(m.token, m.chatID, "👑 <b>Telegram admins</b>\n\n"+strings.Join(lines, "\n"), ownerMenuKB())
}

func cmdAdmin(m *msgCtx) {
	if m.chatID != m.ownerID {
		tgSendKB(m.token, m.chatID, "⚠️ Only the owner can change Telegram admins.", ownerMenuKB())
		return
	}
	fields := strings.Fields(m.arg)
	if len(fields) < 2 {
		tgSendKB(m.token, m.chatID, "👑 <b>Admin access</b>\n\n<code>/admins</code>\n<code>/admin add &lt;telegram-id&gt; [label]</code>\n<code>/admin remove &lt;telegram-id&gt;</code>", ownerMenuKB())
		return
	}
	id, err := strconv.ParseInt(fields[1], 10, 64)
	if err != nil || id <= 0 {
		tgSendKB(m.token, m.chatID, "⚠️ Telegram ID must be numeric.", ownerMenuKB())
		return
	}
	switch fields[0] {
	case "add":
		label := ""
		if len(fields) > 2 {
			label = strings.Join(fields[2:], " ")
		}
		if _, err := m.db.Exec(`INSERT INTO TelegramAdmin (chat_id, label, added_at) VALUES (?, ?, ?)
			ON CONFLICT(chat_id) DO UPDATE SET label = excluded.label`, id, label, float64(time.Now().Unix())); err != nil {
			tgSendKB(m.token, m.chatID, "❌ Could not add the admin.", ownerMenuKB())
			return
		}
		audit.Record(m.db, "telegram-bot", "TelegramAdmin.Add", "warning", "Telegram admin added.", map[string]any{"chat_id": id, "label": label})
		tgSendKB(m.token, m.chatID, "✅ Added Telegram admin <code>"+strconv.FormatInt(id, 10)+"</code>.", ownerMenuKB())
	case "remove", "del":
		if id == m.ownerID {
			tgSendKB(m.token, m.chatID, "⚠️ The owner cannot be removed.", ownerMenuKB())
			return
		}
		_, _ = m.db.Exec(`DELETE FROM TelegramAdmin WHERE chat_id = ?`, id)
		audit.Record(m.db, "telegram-bot", "TelegramAdmin.Remove", "warning", "Telegram admin removed.", map[string]any{"chat_id": id})
		tgSendKB(m.token, m.chatID, "✅ Removed Telegram admin <code>"+strconv.FormatInt(id, 10)+"</code>.", ownerMenuKB())
	default:
		tgSendKB(m.token, m.chatID, "⚠️ Use add or remove.", ownerMenuKB())
	}
}
