// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

package telemetry

import (
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/anonysec/OVManager/internal/audit"
)

var tgUndoWindow = 10 * time.Second

var settingColumn = map[string]string{
	"subpath": "subscription_path", "subprefix": "subscription_url_prefix",
	"backup": "auto_backup_enabled", "backuptime": "auto_backup_time",
	"telegrambackup": "telegram_backup_enabled",
}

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
	for _, b := range list {
		lines = append(lines, "• "+tgEsc(b.Name)+" · "+formatBytes(b.Size))
	}
	tgSendKB(m.token, m.chatID, "💾 <b>Backups</b> (restore in the web panel)\n\n"+strings.Join(lines, "\n"), ownerMenuKB())
}
