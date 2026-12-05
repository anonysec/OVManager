// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

package telemetry

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/anonysec/OVManager/internal/audit"
	"github.com/anonysec/OVManager/internal/node"
)

var tgUndoWindow = 10 * time.Second

type tgPendingDelete struct {
	kind string
	id   int64
	name string
	uuid string
}

var tgPendingDeletes sync.Map // chatID -> *tgPendingDelete

func tgQueueDelete(chatID int64, token, kind string, id int64, uuid, name string, run func() error) {
	tgCancelDelete(chatID)
	p := &tgPendingDelete{kind: kind, id: id, uuid: uuid, name: name}
	tgPendingDeletes.Store(chatID, p)
	time.AfterFunc(tgUndoWindow, func() {
		cur, ok := tgPendingDeletes.Load(chatID)
		if !ok || cur != p {
			return
		}
		tgPendingDeletes.Delete(chatID)
		if err := run(); err != nil {
			tgSend(token, chatID, "❌ Delete failed for <b>"+tgEsc(name)+"</b>: "+tgEsc(err.Error()))
			return
		}
		tgSend(token, chatID, "🗑 Deleted <b>"+tgEsc(name)+"</b>.")
	})
}

func tgCancelDelete(chatID int64) bool {
	_, ok := tgPendingDeletes.LoadAndDelete(chatID)
	return ok
}

func tgFindNode(db *sql.DB, q string) *node.Node {
	q = strings.TrimSpace(q)
	if q == "" {
		return nil
	}
	if id, err := strconv.ParseInt(q, 10, 64); err == nil {
		if n := node.GetNodeByID(db, id); n != nil {
			return n
		}
	}
	var id int64
	if db.QueryRow(`SELECT id FROM Node WHERE name = ?`, q).Scan(&id) == nil {
		return node.GetNodeByID(db, id)
	}
	return nil
}

func tgStrPtr(s string) *string { return &s }

type pendingNodeAdd struct {
	req node.NodeCreate
	fp  string
}

var tgPendingNodeAdds sync.Map // chatID -> *pendingNodeAdd

func cmdNodeAdd(m *msgCtx) {
	fields := strings.Fields(m.arg)
	if len(fields) < 3 {
		tgSendKB(m.token, m.chatID, "🖥 <b>Add node</b>\n\nUsage: <code>/nodeadd &lt;name&gt; &lt;address&gt; &lt;api-key&gt; [port] [protocol] [ovpn-port] [tunnel]</code>\n\nExample: <code>/nodeadd node2 203.0.113.5 secret 2083 udp 1194 10.66.2.1</code>", ownerMenuKB())
		return
	}
	name, address, key := fields[0], fields[1], fields[2]
	if len([]rune(name)) < 1 || len([]rune(name)) > 64 || address == "" || key == "" {
		tgSendKB(m.token, m.chatID, "⚠️ Name, address and API key are required.", ownerMenuKB())
		return
	}
	port := 2083
	ovpnPort := 1194
	protocol := "udp"
	tunnel := ""
	if len(fields) > 3 {
		if n, err := strconv.Atoi(fields[3]); err == nil && n > 0 && n <= 65535 {
			port = n
		} else {
			tgSendKB(m.token, m.chatID, "⚠️ Sync port must be 1..65535.", ownerMenuKB())
			return
		}
	}
	if len(fields) > 4 {
		if fields[4] != "udp" && fields[4] != "tcp" && fields[4] != "both" {
			tgSendKB(m.token, m.chatID, "⚠️ Protocol must be udp, tcp, or both.", ownerMenuKB())
			return
		}
		protocol = fields[4]
	}
	if len(fields) > 5 {
		if n, err := strconv.Atoi(fields[5]); err == nil && n > 0 && n <= 65535 {
			ovpnPort = n
		} else {
			tgSendKB(m.token, m.chatID, "⚠️ OpenVPN port must be 1..65535.", ownerMenuKB())
			return
		}
	}
	if len(fields) > 6 {
		tunnel = fields[6]
	}
	cert := node.FetchServerCert(address, port, 5*time.Second)
	if cert == "" {
		tgSendKB(m.token, m.chatID, "❌ Could not fetch the node certificate.", ownerMenuKB())
		return
	}
	fp := node.CertFingerprint(cert)
	req := node.NodeCreate{
		Name: name, Address: address, Port: port, OVPNPort: ovpnPort,
		Protocol: protocol, TunnelAddress: tgStrPtr(tunnel), Key: tgStrPtr(key),
		Cert: tgStrPtr(cert), Status: func() *bool { b := true; return &b }(),
	}
	tgPendingNodeAdds.Store(m.chatID, &pendingNodeAdd{req: req, fp: fp})
	tgSendKB(m.token, m.chatID, "🔐 <b>Confirm node certificate</b>\n\nNode: <b>"+tgEsc(name)+"</b>\nFingerprint:\n<code>"+tgEsc(fp)+"</code>\n\nVerify this matches the node before adding it.", map[string]any{"inline_keyboard": [][]map[string]any{
		{{"text": "Add node", "callback_data": "node:addok"}, {"text": "Cancel", "callback_data": "node:addcancel"}},
	}})
}

func cmdNodeEdit(m *msgCtx) {
	fields := strings.Fields(m.arg)
	if len(fields) < 2 {
		tgSendKB(m.token, m.chatID, "🖥 <b>Edit node</b>\n\nUsage: <code>/nodeedit &lt;name|id&gt; name=... address=... port=... protocol=... ovpn_port=... tunnel=... status=on|off key=...</code>", ownerMenuKB())
		return
	}
	n := tgFindNode(m.db, fields[0])
	if n == nil {
		tgSendKB(m.token, m.chatID, "⚠️ Node not found.", ownerMenuKB())
		return
	}
	req := node.NodeCreate{
		Name: n.Name, Address: n.Address, Port: n.Port, OVPNPort: n.OVPNPort,
		Protocol: n.Protocol, TunnelAddress: tgStrPtr(n.TunnelAddress),
		Status:   func() *bool { b := n.Status; return &b }(),
		Settings: json.RawMessage(n.Settings),
	}
	if n.CountryCode.Valid {
		req.CountryCode = tgStrPtr(n.CountryCode.String)
	}
	for _, raw := range fields[1:] {
		k, v, ok := strings.Cut(raw, "=")
		if !ok {
			tgSendKB(m.token, m.chatID, "⚠️ Each change must be key=value.", ownerMenuKB())
			return
		}
		switch k {
		case "name":
			req.Name = v
		case "address":
			req.Address = v
		case "port":
			if n, err := strconv.Atoi(v); err == nil && n > 0 && n <= 65535 {
				req.Port = n
			} else {
				tgSendKB(m.token, m.chatID, "⚠️ Invalid port.", ownerMenuKB())
				return
			}
		case "ovpn_port":
			if n, err := strconv.Atoi(v); err == nil && n > 0 && n <= 65535 {
				req.OVPNPort = n
			} else {
				tgSendKB(m.token, m.chatID, "⚠️ Invalid OpenVPN port.", ownerMenuKB())
				return
			}
		case "protocol":
			if v != "udp" && v != "tcp" && v != "both" {
				tgSendKB(m.token, m.chatID, "⚠️ Protocol must be udp, tcp, or both.", ownerMenuKB())
				return
			}
			req.Protocol = v
		case "tunnel":
			req.TunnelAddress = tgStrPtr(v)
		case "status":
			b := v == "on" || v == "true" || v == "1"
			req.Status = &b
		case "key":
			req.Key = tgStrPtr(v)
		default:
			tgSendKB(m.token, m.chatID, "⚠️ Unknown field: "+tgEsc(k), ownerMenuKB())
			return
		}
	}
	ok, msg := node.UpdateNodeHandler(n.ID, req, m.db)
	if !ok {
		tgSendKB(m.token, m.chatID, "❌ "+tgEsc(msg), tgNodeKeyboard(n))
		return
	}
	tgSendKB(m.token, m.chatID, "✅ "+tgEsc(msg), tgNodeKeyboard(n))
}

func cmdNodeDelete(m *msgCtx) {
	n := tgFindNode(m.db, m.arg)
	if n == nil {
		tgSendKB(m.token, m.chatID, "⚠️ Usage: <code>/nodedel &lt;name|id&gt;</code>", ownerMenuKB())
		return
	}
	tgSendKB(m.token, m.chatID, "🗑 Delete node <b>"+tgEsc(n.Name)+"</b>? Its users and configs are removed. Undo is available for 10 seconds.", map[string]any{"inline_keyboard": [][]map[string]any{
		{{"text": "Delete node", "callback_data": "node:delok:" + strconv.FormatInt(n.ID, 10)}, {"text": "Cancel", "callback_data": "n:show:" + strconv.FormatInt(n.ID, 10)}},
	}})
}

var settingColumn = map[string]string{
	"subpath": "subscription_path", "subprefix": "subscription_url_prefix",
	"backup": "auto_backup_enabled", "backuptime": "auto_backup_time",
	"telegrambackup": "telegram_backup_enabled",
}

func cmdSet(m *msgCtx) {
	fields := strings.Fields(m.arg)
	if len(fields) < 2 {
		tgSendKB(m.token, m.chatID, "⚙️ <b>Set</b>\n\n<code>/set subpath &lt;path&gt;</code>\n<code>/set subprefix &lt;url|none&gt;</code>\n<code>/set backup on|off</code>\n<code>/set backuptime HH:MM</code>\n<code>/set telegrambackup on|off</code>", ownerMenuKB())
		return
	}
	key, value := fields[0], strings.Join(fields[1:], " ")
	col, ok := settingColumn[key]
	if !ok {
		tgSendKB(m.token, m.chatID, "⚠️ Unknown setting: "+tgEsc(key), ownerMenuKB())
		return
	}
	switch key {
	case "subpath":
		if !regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}$`).MatchString(value) {
			tgSendKB(m.token, m.chatID, "⚠️ Subscription path must be 1..40 letters, digits, _ or -.", ownerMenuKB())
			return
		}
		switch strings.ToLower(value) {
		case "api", "dashboard", "login", "logout", "health", "assets", "static", "fonts", "icons", "doc", "openapi.json":
			tgSendKB(m.token, m.chatID, "⚠️ That path is reserved.", ownerMenuKB())
			return
		}
	case "subprefix":
		if value == "none" || value == "-" {
			value = ""
		} else {
			u, err := url.Parse(value)
			if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
				tgSendKB(m.token, m.chatID, "⚠️ Prefix must be an http(s) URL or none.", ownerMenuKB())
				return
			}
			value = strings.TrimRight(value, "/")
		}
	case "backup", "telegrambackup":
		b := value == "on" || value == "true" || value == "1"
		if value != "on" && value != "off" && value != "true" && value != "false" && value != "1" && value != "0" {
			tgSendKB(m.token, m.chatID, "⚠️ Use on or off.", ownerMenuKB())
			return
		}
		value = "0"
		if b {
			value = "1"
		}
	case "backuptime":
		if !regexp.MustCompile(`^([01]?[0-9]|2[0-3]):[0-5][0-9]$`).MatchString(value) {
			tgSendKB(m.token, m.chatID, "⚠️ Time must be HH:MM.", ownerMenuKB())
			return
		}
	}
	if _, err := m.db.Exec(`UPDATE Setting SET `+col+` = ? WHERE id = (SELECT MIN(id) FROM Setting)`, value); err != nil {
		tgSendKB(m.token, m.chatID, "❌ Could not save the setting.", ownerMenuKB())
		return
	}
	audit.Record(m.db, "telegram-bot", "Setting.Update", "info", "Setting changed via Telegram.", map[string]any{"key": key, "value": value})
	tgSendKB(m.token, m.chatID, "✅ <b>"+tgEsc(key)+"</b> set to <code>"+tgEsc(value)+"</code>.", ownerMenuKB())
}

func cmdAudit(m *msgCtx) {
	limit := 10
	if n, err := strconv.Atoi(strings.TrimSpace(m.arg)); err == nil && n > 0 && n <= 30 {
		limit = n
	}
	rows, err := m.db.Query(`SELECT ts, actor, action, target, COALESCE(detail,'') FROM audit_logs ORDER BY id DESC LIMIT ?`, limit)
	if err != nil {
		tgSendKB(m.token, m.chatID, "❌ Could not read the audit log.", ownerMenuKB())
		return
	}
	defer rows.Close()
	var lines []string
	for rows.Next() {
		var ts float64
		var actor, action, target, detail string
		if rows.Scan(&ts, &actor, &action, &target, &detail) != nil {
			continue
		}
		lines = append(lines, "• "+time.Unix(int64(ts), 0).UTC().Format("01-02 15:04")+" <b>"+tgEsc(action)+"</b> "+tgEsc(target))
	}
	if len(lines) == 0 {
		tgSendKB(m.token, m.chatID, "ℹ️ No audit entries.", ownerMenuKB())
		return
	}
	tgSendKB(m.token, m.chatID, "📜 <b>Recent audit</b>\n\n"+strings.Join(lines, "\n"), ownerMenuKB())
}

func cmdLogs(m *msgCtx) {
	fields := strings.Fields(m.arg)
	n := tgFindNode(m.db, fields[0])
	if n == nil {
		var id int64
		if m.db.QueryRow(`SELECT id FROM Node ORDER BY id LIMIT 1`).Scan(&id) == nil {
			n = node.GetNodeByID(m.db, id)
		}
	}
	if n == nil {
		tgSendKB(m.token, m.chatID, "ℹ️ No nodes configured.", ownerMenuKB())
		return
	}
	level := "INFO"
	if len(fields) > 1 {
		level = strings.ToUpper(fields[1])
	}
	c := node.NodeClient(n, node.PanelIDFor(m.db))
	if c == nil {
		tgSendKB(m.token, m.chatID, "❌ Node client unavailable.", tgNodeKeyboard(n))
		return
	}
	logs, err := c.GetLogs(level, 30)
	if err != nil || logs == nil {
		tgSendKB(m.token, m.chatID, "❌ Could not fetch node logs.", tgNodeKeyboard(n))
		return
	}
	var lines []string
	for i := len(logs.Records) - 1; i >= 0 && len(lines) < 20; i-- {
		r := logs.Records[i]
		lines = append(lines, "• "+tgEsc(r.Time)+" <b>"+tgEsc(r.Level)+"</b> "+tgEsc(r.Message))
	}
	if len(lines) == 0 {
		tgSendKB(m.token, m.chatID, "ℹ️ Node returned no log records.", tgNodeKeyboard(n))
		return
	}
	text := "📜 <b>Logs: " + tgEsc(n.Name) + "</b>\n\n" + strings.Join(lines, "\n")
	if len(text) > 3800 {
		text = text[:3800] + "…"
	}
	tgSendKB(m.token, m.chatID, text, tgNodeKeyboard(n))
}

func cmdBackups(m *msgCtx) {
	if TgAdminListBackups == nil {
		tgSendKB(m.token, m.chatID, "❌ Backup listing is unavailable.", ownerMenuKB())
		return
	}
	list, err := TgAdminListBackups()
	if err != nil {
		tgSendKB(m.token, m.chatID, "❌ Could not list backups.", ownerMenuKB())
		return
	}
	if len(list) == 0 {
		tgSendKB(m.token, m.chatID, "ℹ️ No backups found.", ownerMenuKB())
		return
	}
	if len(list) > 10 {
		list = list[:10]
	}
	var lines []string
	var kbd [][]map[string]any
	for _, b := range list {
		lines = append(lines, "• "+tgEsc(b.Name)+" · "+formatBytes(b.Size))
		if len("b:restore:"+b.Name) <= 64 {
			kbd = append(kbd, []map[string]any{{"text": "♻️ " + b.Name, "callback_data": "b:restore:" + b.Name}})
		}
	}
	tgSendKB(m.token, m.chatID, "💾 <b>Backups</b>\n\n"+strings.Join(lines, "\n"), map[string]any{"inline_keyboard": kbd})
}

func tgManageNodeCallback(db *sql.DB, token string, chatID int64, callbackID, data string) bool {
	switch {
	case data == "node:addok":
		v, ok := tgPendingNodeAdds.LoadAndDelete(chatID)
		if !ok {
			tgAnswerCallback(token, callbackID, "Expired")
			return true
		}
		p := v.(*pendingNodeAdd)
		p.req.ExpectedFingerprint = tgStrPtr(p.fp)
		okAdd, msg := node.AddNodeHandler(p.req, db)
		if !okAdd {
			tgSendKB(token, chatID, "❌ "+tgEsc(msg), ownerMenuKB())
		} else {
			tgSendKB(token, chatID, "✅ "+tgEsc(msg), ownerMenuKB())
		}
		return true
	case data == "node:addcancel":
		tgPendingNodeAdds.Delete(chatID)
		tgSendKB(token, chatID, "Cancelled.", ownerMenuKB())
		return true
	case strings.HasPrefix(data, "node:del:"):
		id, err := strconv.ParseInt(strings.TrimPrefix(data, "node:del:"), 10, 64)
		if err != nil {
			return true
		}
		n := node.GetNodeByID(db, id)
		if n == nil {
			tgSendKB(token, chatID, "⚠️ Node not found.", ownerMenuKB())
			return true
		}
		tgSendKB(token, chatID, "🗑 Delete <b>"+tgEsc(n.Name)+"</b>? Its users and configs are removed. Undo is available for 10 seconds.", map[string]any{"inline_keyboard": [][]map[string]any{
			{{"text": "Delete node", "callback_data": "node:delok:" + strconv.FormatInt(id, 10)}, {"text": "Cancel", "callback_data": "n:show:" + strconv.FormatInt(id, 10)}},
		}})
		return true
	case strings.HasPrefix(data, "node:delok:"):
		id, err := strconv.ParseInt(strings.TrimPrefix(data, "node:delok:"), 10, 64)
		if err != nil {
			return true
		}
		n := node.GetNodeByID(db, id)
		if n == nil {
			tgSendKB(token, chatID, "⚠️ Node not found.", ownerMenuKB())
			return true
		}
		tgQueueDelete(chatID, token, "node", id, "", n.Name, func() error {
			if !node.DeleteNodeHandler(id, db) {
				return fmt.Errorf("node delete failed")
			}
			audit.Record(db, "telegram-bot", "Node.Delete", "warning", "Node deleted via Telegram.", map[string]any{"target": n.Name})
			return nil
		})
		tgSendKB(token, chatID, "🗑 Delete queued for <b>"+tgEsc(n.Name)+"</b>. Undo within 10 seconds.", map[string]any{"inline_keyboard": [][]map[string]any{{{"text": "Undo", "callback_data": "node:undel:" + strconv.FormatInt(id, 10)}}}})
		return true
	case strings.HasPrefix(data, "node:undel:"):
		if tgCancelDelete(chatID) {
			tgSendKB(token, chatID, "↩️ Node delete cancelled.", ownerMenuKB())
		}
		return true
	}
	return false
}
