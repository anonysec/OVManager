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
	run  func() error
}

var tgPendingDeletes sync.Map // chatID -> *tgPendingDelete

func tgQueueDelete(chatID int64, token, kind string, id int64, uuid, name string, run func() error) {
	tgCancelDelete(chatID)
	p := &tgPendingDelete{kind: kind, id: id, uuid: uuid, name: name, run: run}
	tgPendingDeletes.Store(chatID, p)
	time.AfterFunc(tgUndoWindow, func() { tgExecutePendingDelete(chatID, token, p) })
}

// tgExecutePendingDelete runs a queued delete unless it was cancelled or
// replaced. The timer calls it when the undo window expires.
func tgExecutePendingDelete(chatID int64, token string, p *tgPendingDelete) {
	cur, ok := tgPendingDeletes.Load(chatID)
	if !ok || cur != p {
		return
	}
	tgPendingDeletes.Delete(chatID)
	if err := p.run(); err != nil {
		tgSend(token, chatID, "❌ Delete failed for <b>"+tgEsc(p.name)+"</b>: "+tgEsc(err.Error()))
		return
	}
	tgSend(token, chatID, "🗑 Deleted <b>"+tgEsc(p.name)+"</b>.")
}

func tgCancelDelete(chatID int64) bool {
	_, ok := tgPendingDeletes.LoadAndDelete(chatID)
	return ok
}

func cmdSet(m *msgCtx) {
	fields := strings.Fields(m.arg)
	if len(fields) < 2 {
		m.reply("⚙️ <b>Set</b>\n\n<code>/set subpath &lt;path&gt;</code>\n<code>/set subprefix &lt;url|none&gt;</code>\n<code>/set backup on|off</code>\n<code>/set backuptime HH:MM</code>\n<code>/set telegrambackup on|off</code>", ownerMenuBackKB())
		return
	}
	key, value := fields[0], strings.Join(fields[1:], " ")
	col, ok := settingColumn[key]
	if !ok {
		m.reply("⚠️ Unknown setting: "+tgEsc(key), ownerMenuBackKB())
		return
	}
	switch key {
	case "subpath":
		if !regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}$`).MatchString(value) {
			m.reply("⚠️ Subscription path must be 1..40 letters, digits, _ or -.", ownerMenuBackKB())
			return
		}
		switch strings.ToLower(value) {
		case "api", "dashboard", "login", "logout", "health", "assets", "static", "fonts", "icons", "doc", "openapi.json":
			m.reply("⚠️ That path is reserved.", ownerMenuBackKB())
			return
		}
	case "subprefix":
		if value == "none" || value == "-" {
			value = ""
		} else {
			u, err := url.Parse(value)
			if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
				m.reply("⚠️ Prefix must be an http(s) URL or none.", ownerMenuBackKB())
				return
			}
			value = strings.TrimRight(value, "/")
		}
	case "backup", "telegrambackup":
		b := value == "on" || value == "true" || value == "1"
		if value != "on" && value != "off" && value != "true" && value != "false" && value != "1" && value != "0" {
			m.reply("⚠️ Use on or off.", ownerMenuBackKB())
			return
		}
		value = "0"
		if b {
			value = "1"
		}
	case "backuptime":
		if !regexp.MustCompile(`^([01]?[0-9]|2[0-3]):[0-5][0-9]$`).MatchString(value) {
			m.reply("⚠️ Time must be HH:MM.", ownerMenuBackKB())
			return
		}
	}
	if _, err := m.db.Exec(`UPDATE Setting SET `+col+` = ? WHERE id = (SELECT MIN(id) FROM Setting)`, value); err != nil {
		m.reply("❌ Could not save the setting.", ownerMenuBackKB())
		return
	}
	audit.Record(m.db, "telegram-bot", "Setting.Update", "info", "Setting changed via Telegram.", map[string]any{"key": key, "value": value})
	m.reply("✅ <b>"+tgEsc(key)+"</b> set to <code>"+tgEsc(value)+"</code>.", ownerMenuBackKB())
}

func cmdAudit(m *msgCtx) {
	limit := 10
	if n, err := strconv.Atoi(strings.TrimSpace(m.arg)); err == nil && n > 0 && n <= 30 {
		limit = n
	}
	rows, err := m.db.Query(`SELECT ts, actor, action, target, COALESCE(detail,'') FROM audit_logs ORDER BY id DESC LIMIT ?`, limit)
	if err != nil {
		m.reply("❌ Could not read the audit log.", ownerMenuBackKB())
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
		m.reply("ℹ️ No audit entries.", ownerMenuBackKB())
		return
	}
	m.reply("📜 <b>Recent audit</b>\n\n"+strings.Join(lines, "\n"), ownerMenuBackKB())
}

func cmdBackups(m *msgCtx) {
	if TgAdminListBackups == nil {
		m.reply("❌ Backup listing is unavailable.", ownerMenuBackKB())
		return
	}
	list, err := TgAdminListBackups()
	if err != nil {
		m.reply("❌ Could not list backups.", ownerMenuBackKB())
		return
	}
	if len(list) == 0 {
		m.reply("ℹ️ No backups found.", ownerMenuBackKB())
		return
	}
	if len(list) > 10 {
		list = list[:10]
	}
	var lines []string
	for _, b := range list {
		lines = append(lines, "• "+tgEsc(b.Name)+" · "+formatBytes(b.Size))
	}
	m.reply("💾 <b>Backups</b> (restore in the web panel)\n\n"+strings.Join(lines, "\n"), ownerMenuBackKB())
}
